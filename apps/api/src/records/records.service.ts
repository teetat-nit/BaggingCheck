import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  buildPhotoKey,
  checkAreaRules,
  IDEMPOTENCY_TTL_SECONDS,
  looksLikeImage,
  type PhotoContentType,
  PRESIGN_GET_TTL_SECONDS,
  PRESIGN_PUT_TTL_SECONDS,
  PRESIGN_RATE_LIMIT_PER_MINUTE,
  type VersionConflictInfo,
} from '@bagcheck/contracts';
import type { AreaContext } from '../areas/area-access.js';
import type { Principal } from '../auth/principal.js';
import { uuidv7 } from '../common/ids.js';
import { DomainError } from '../common/http/domain-error.js';
import { isSerializationFailure } from '../common/prisma/db-errors.js';
import { PrismaService, type Tx } from '../common/prisma/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { OBJECT_STORE, type ObjectStore } from '../storage/object-store.js';
import type {
  ConfirmPhotoResponseDto,
  PresignPhotoDto,
  PresignPhotoResponseDto,
  RecordResponseDto,
  SaveVersionDto,
  SaveVersionResponseDto,
} from './dto.js';

export interface SaveResult {
  status: number;
  body: SaveVersionResponseDto;
  replayed: boolean;
}

/** Bytes needed to recognise JPEG (3) and WebP (12) magic numbers. */
const MAGIC_BYTES = 16;

/**
 * Lot lookup, photo upload handshake and append-only saves (spec sections 4 and 5).
 * Every query runs in withRls (layer 3); AreaGuard (layer 2) has already checked the Area,
 * and the Area passed in here is the one it verified, never a client value.
 */
@Injectable()
export class RecordsService {
  private readonly logger = new Logger(RecordsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(OBJECT_STORE) private readonly store: ObjectStore,
  ) {}

  private ctx(p: Principal) {
    return { userId: p.userId, allAreas: p.allAreas };
  }

  // ------------------------------------------------------------- GET /records/:lotNo

  async getRecord(
    p: Principal,
    area: AreaContext | null,
    lotNo: string,
  ): Promise<RecordResponseDto> {
    if (!area) throw new DomainError('LOT_NOT_FOUND');
    const found = await this.prisma.withRls(this.ctx(p), async (tx) => {
      const record = await tx.evidenceRecord.findUnique({
        where: { lotNo },
        include: { area: { select: { id: true, code: true } } },
      });
      // Version 0 = claimed by a first upload but never saved: still "new" (ADR-008 #5).
      if (!record || record.currentVersionNo === 0) return null;
      const version = await tx.version.findUniqueOrThrow({
        where: { recordId_versionNo: { recordId: record.id, versionNo: record.currentVersionNo } },
        include: {
          creator: { select: { id: true, displayName: true } },
          photos: { orderBy: { position: 'asc' }, include: { photo: true } },
        },
      });
      return { record, version };
    });
    if (!found) throw new DomainError('LOT_NOT_FOUND');

    const { record, version } = found;
    // Presigning is local HMAC work: no S3 round trip per photo.
    const photos = await Promise.all(
      version.photos.map(async (vp) => ({
        photoId: vp.photo.id,
        position: vp.position,
        contentType: vp.photo.contentType as PhotoContentType,
        width: vp.photo.width,
        height: vp.photo.height,
        takenAt: vp.photo.takenAt?.toISOString() ?? null,
        url: await this.store.presignGet(vp.photo.s3Key, PRESIGN_GET_TTL_SECONDS),
      })),
    );
    return {
      lotNo: record.lotNo,
      area: record.area,
      currentVersion: {
        versionNo: version.versionNo,
        createdAt: version.createdAt.toISOString(),
        createdBy: version.creator,
        reason: version.reason,
        areaRulesVersion: version.areaRulesVersion,
        photos,
      },
      urlsExpireAt: new Date(Date.now() + PRESIGN_GET_TTL_SECONDS * 1000).toISOString(),
    };
  }

  // ------------------------------------------------- POST /records/:lotNo/photos:presign

  async presign(
    p: Principal,
    area: AreaContext,
    lotNo: string,
    dto: PresignPhotoDto,
  ): Promise<PresignPhotoResponseDto> {
    const { photoId, key } = await this.prisma.withRls(this.ctx(p), async (tx) => {
      const recent = await tx.photo.count({
        where: { uploadedBy: p.userId, createdAt: { gt: new Date(Date.now() - 60_000) } },
      });
      if (recent >= PRESIGN_RATE_LIMIT_PER_MINUTE) {
        throw new DomainError('RATE_LIMITED', 'Too many uploads. Wait a minute and try again.');
      }

      // First upload claims the Lot for this Area (invariant 1; ADR-008 #5).
      const record = await this.claimRecord(tx, p, area, lotNo);
      const pending = await tx.photo.count({
        where: { recordId: record.id, uploadedBy: p.userId, status: 'pending' },
      });
      if (pending >= record.maxPhotos) {
        throw new DomainError('RULE_MAX_PHOTOS', 'Too many unfinished uploads for this Lot.');
      }

      const id = uuidv7();
      const s3Key = buildPhotoKey(record.areaCode, lotNo, id); // built on the server only
      await tx.photo.create({
        data: {
          id,
          recordId: record.id,
          s3Key,
          sha256: dto.sha256,
          bytes: dto.bytes,
          contentType: dto.contentType,
          width: dto.width ?? null,
          height: dto.height ?? null,
          takenAt: dto.takenAt ? new Date(dto.takenAt) : null,
          uploadedBy: p.userId,
        },
      });
      return { photoId: id, key: s3Key };
    });

    const upload = await this.store.presignPut(
      key,
      { contentType: dto.contentType, sha256: dto.sha256 },
      PRESIGN_PUT_TTL_SECONDS,
    );
    return {
      photoId,
      upload: {
        url: upload.url,
        method: 'PUT',
        headers: upload.headers,
        expiresAt: upload.expiresAt.toISOString(),
      },
    };
  }

  // -------------------------------------------- POST /records/:lotNo/photos/:id:confirm

  async confirm(p: Principal, lotNo: string, photoId: string): Promise<ConfirmPhotoResponseDto> {
    const photo = await this.prisma.withRls(this.ctx(p), (tx) =>
      tx.photo.findFirst({ where: { id: photoId, record: { lotNo } } }),
    );
    if (!photo) throw new DomainError('NOT_FOUND', 'Photo not found for this Lot.');
    if (photo.status === 'confirmed') return { photoId, status: 'confirmed' }; // idempotent
    if (photo.uploadedBy !== p.userId) {
      throw new DomainError('FORBIDDEN', 'Only the uploader can confirm a photo.');
    }

    const stored = await this.store.head(photo.s3Key);
    if (!stored) throw new DomainError('PHOTO_NOT_CONFIRMED', 'The upload has not arrived yet.');
    if (
      stored.bytes !== photo.bytes ||
      stored.contentType !== photo.contentType ||
      stored.sha256 !== photo.sha256
    ) {
      this.logger.warn({ msg: 'UploadFailed', reason: 'checksum_mismatch', userId: p.userId });
      throw new DomainError('CHECKSUM_MISMATCH', 'The uploaded file does not match. Upload again.');
    }
    const start = await this.store.readStart(photo.s3Key, MAGIC_BYTES);
    if (!start || !looksLikeImage(photo.contentType as PhotoContentType, start)) {
      this.logger.warn({ msg: 'UploadFailed', reason: 'not_an_image', userId: p.userId });
      throw new DomainError('VALIDATION_FAILED', 'The uploaded file is not a JPEG or WebP image.');
    }

    await this.prisma.withRls(this.ctx(p), (tx) =>
      tx.photo.updateMany({
        where: { id: photoId, status: 'pending' },
        data: { status: 'confirmed' },
      }),
    );
    return { photoId, status: 'confirmed' };
  }

  // -------------------------------------------------- POST /records/:lotNo/versions

  /** Spec section 4 "Save-version transaction", plus Idempotency-Key replay (section 5). */
  async saveVersion(
    p: Principal,
    area: AreaContext,
    lotNo: string,
    dto: SaveVersionDto,
    idempotencyKey: string | undefined,
  ): Promise<SaveResult> {
    const reason = dto.reason?.trim() || null;
    const requestHash = createHash('sha256')
      .update(JSON.stringify([lotNo, area.id, dto.expectedVersion, dto.photoIds, reason]))
      .digest('hex');

    try {
      const result = await this.prisma.withRls(
        this.ctx(p),
        async (tx): Promise<SaveResult> => {
          if (idempotencyKey) {
            // Same user + key: concurrent retries queue here, then see the first result.
            // pg_advisory_xact_lock returns `void`, which Prisma cannot read: select a constant.
            await tx.$queryRaw`SELECT 1 AS locked
              FROM pg_advisory_xact_lock(hashtextextended(${`${p.userId}:${idempotencyKey}`}, 0))`;
            const previous = await tx.idempotencyKey.findUnique({
              where: { userId_key: { userId: p.userId, key: idempotencyKey } },
            });
            if (previous && previous.expiresAt > new Date()) {
              if (previous.requestHash !== requestHash) {
                throw new DomainError(
                  'VALIDATION_FAILED',
                  'This Idempotency-Key was already used for a different request.',
                );
              }
              return {
                status: previous.responseStatus,
                body: previous.responseBody as unknown as SaveVersionResponseDto,
                replayed: true,
              };
            }
            if (previous) {
              await tx.idempotencyKey.delete({
                where: { userId_key: { userId: p.userId, key: idempotencyKey } },
              });
            }
          }

          // 1. Lock the record (create it if this is the Lot's first save).
          const record = await this.claimRecord(tx, p, area, lotNo, { forUpdate: true });

          // 2. Optimistic concurrency: refuse a stale save, change nothing.
          if (record.currentVersionNo !== dto.expectedVersion) {
            throw await this.conflict(tx, record.id, record.currentVersionNo);
          }

          // 3. Area rules in force now (invariant 6).
          const rules = await tx.area.findUniqueOrThrow({ where: { id: area.id } });
          const violation = checkAreaRules(
            {
              minPhotos: rules.minPhotos,
              maxPhotos: rules.maxPhotos,
              reasonRequiredOnUpdate: rules.reasonRequiredOnUpdate,
            },
            { photoCount: dto.photoIds.length, reason, isUpdate: record.currentVersionNo > 0 },
          );
          if (violation) {
            throw new DomainError(violation, undefined, {
              minPhotos: rules.minPhotos,
              maxPhotos: rules.maxPhotos,
            });
          }

          // 4. Every photo confirmed and belonging to this Lot (RLS limits it to readable ones).
          const photos = await tx.photo.findMany({
            where: { id: { in: dto.photoIds } },
            select: { id: true, status: true, recordId: true },
          });
          const ok = new Set(
            photos
              .filter((x) => x.status === 'confirmed' && x.recordId === record.id)
              .map((x) => x.id),
          );
          const bad = dto.photoIds.filter((id) => !ok.has(id));
          if (bad.length > 0) {
            throw new DomainError(
              'PHOTO_NOT_CONFIRMED',
              'Some photos are not uploaded and confirmed.',
              {
                photoIds: bad,
              },
            );
          }

          // 5. Append the version, link photos, advance the record.
          const versionNo = record.currentVersionNo + 1;
          const version = await tx.version.create({
            data: {
              recordId: record.id,
              versionNo,
              photoCount: dto.photoIds.length,
              reason,
              areaRulesVersion: rules.rulesVersion, // the trigger enforces the same value
              createdBy: p.userId,
            },
          });
          if (dto.photoIds.length > 0) {
            await tx.versionPhoto.createMany({
              data: dto.photoIds.map((photoId, position) => ({
                versionId: version.id,
                photoId,
                position,
              })),
            });
          }
          await tx.evidenceRecord.update({
            where: { id: record.id },
            data: { currentVersionNo: versionNo },
          });

          const body: SaveVersionResponseDto = {
            lotNo,
            versionNo,
            photoCount: dto.photoIds.length,
            areaRulesVersion: version.areaRulesVersion,
            createdAt: version.createdAt.toISOString(),
          };
          if (idempotencyKey) {
            await tx.idempotencyKey.create({
              data: {
                userId: p.userId,
                key: idempotencyKey,
                requestHash,
                responseStatus: 201,
                responseBody: body as unknown as Prisma.InputJsonValue,
                expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_SECONDS * 1000),
              },
            });
          }
          return { status: 201, body, replayed: false };
        },
        { timeoutMs: 15_000 },
      );

      if (!result.replayed) {
        // KPI metrics VersionSaved / PhotosPerSave (section 12); EMF in M7.
        this.logger.log({
          msg: 'VersionSaved',
          areaCode: area.code,
          versionNo: result.body.versionNo,
          photoCount: result.body.photoCount,
          userId: p.userId,
        });
      }
      return result;
    } catch (err) {
      if (err instanceof DomainError && err.code === 'VERSION_CONFLICT') {
        this.logger.log({ msg: 'VersionConflict', areaCode: area.code, userId: p.userId });
      }
      // The DB trigger refuses a stale version_no too (40001): report it as the same 409.
      if (isSerializationFailure(err)) throw new DomainError('VERSION_CONFLICT');
      throw err;
    }
  }

  // -------------------------------------------------------------- helpers

  /**
   * Returns the Lot's record, creating it (version 0) in the verified Area if it does not
   * exist. ON CONFLICT makes two first uploads/saves race safely; a Lot that turns out to
   * belong to another Area is invisible under RLS and reported as AREA_MISMATCH.
   */
  private async claimRecord(
    tx: Tx,
    p: Principal,
    area: AreaContext,
    lotNo: string,
    opts: { forUpdate?: boolean } = {},
  ) {
    await tx.$executeRaw`
      INSERT INTO evidence_record (lot_no, area_id, created_by)
      VALUES (${lotNo}, ${area.id}::uuid, ${p.userId}::uuid)
      ON CONFLICT (lot_no) DO NOTHING`;
    const rows = opts.forUpdate
      ? await tx.$queryRaw<{ id: string; area_id: string; current_version_no: number }[]>`
          SELECT id::text, area_id::text, current_version_no
          FROM evidence_record WHERE lot_no = ${lotNo} FOR UPDATE`
      : await tx.$queryRaw<{ id: string; area_id: string; current_version_no: number }[]>`
          SELECT id::text, area_id::text, current_version_no
          FROM evidence_record WHERE lot_no = ${lotNo}`;
    const row = rows[0];
    if (!row || row.area_id !== area.id) throw new DomainError('AREA_MISMATCH');
    const a = await tx.area.findUniqueOrThrow({
      where: { id: area.id },
      select: { code: true, maxPhotos: true },
    });
    return {
      id: row.id,
      currentVersionNo: row.current_version_no,
      areaCode: a.code,
      maxPhotos: a.maxPhotos,
    };
  }

  /** 409 with who saved last and when, for "updated by {name} at {time}" (section 6). */
  private async conflict(tx: Tx, recordId: string, currentVersion: number): Promise<DomainError> {
    const latest =
      currentVersion > 0
        ? await tx.version.findUnique({
            where: { recordId_versionNo: { recordId, versionNo: currentVersion } },
            include: { creator: { select: { displayName: true } } },
          })
        : null;
    const info: VersionConflictInfo = {
      currentVersion,
      updatedBy: latest?.creator.displayName ?? null,
      updatedAt: latest?.createdAt.toISOString() ?? null,
    };
    return new DomainError(
      'VERSION_CONFLICT',
      'This Lot was updated by someone else. Reload to see the latest.',
      { ...info },
    );
  }
}
