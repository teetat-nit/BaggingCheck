import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  type PhotoContentType,
  PRESIGN_GET_TTL_SECONDS,
  type VersionDetail,
} from '@bagcheck/contracts';
import type { AreaContext } from '../areas/area-access.js';
import type { Principal } from '../auth/principal.js';
import { uuidv7 } from '../common/ids.js';
import { DomainError } from '../common/http/domain-error.js';
import { PrismaService, type Tx } from '../common/prisma/prisma.service.js';
import { OBJECT_STORE, type ObjectStore } from '../storage/object-store.js';
import type { ExportResponseDto, VersionHistoryResponseDto, VersionResponseDto } from './dto.js';
import { csv, exportPhotoName, exportZipName, photoChanges } from './history.js';
import { createZip } from './zip.js';

/** Photos fetched from S3 at the same time while building a zip. */
const EXPORT_FETCH_CONCURRENCY = 5;

/**
 * Report by Lot (spec sections 5 and 6, M5): revision history, any version's photos, and a
 * zip of one version. Read-only. AreaGuard has checked the Lot's Area (layer 2); every query
 * runs under RLS (layer 3), so a missed check returns nothing rather than another Area's data.
 */
@Injectable()
export class ReportsService {
  private readonly logger = new Logger(ReportsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(OBJECT_STORE) private readonly store: ObjectStore,
  ) {}

  private ctx(p: Principal) {
    return { userId: p.userId, allAreas: p.allAreas };
  }

  /** The saved record (version ≥ 1) or LOT_NOT_FOUND. */
  private async record(tx: Tx, lotNo: string) {
    const record = await tx.evidenceRecord.findUnique({
      where: { lotNo },
      include: { area: { select: { id: true, code: true } } },
    });
    // Version 0 = claimed by a first upload but never saved: not a Lot yet (ADR-008 #5).
    if (!record || record.currentVersionNo === 0) throw new DomainError('LOT_NOT_FOUND');
    return record;
  }

  private loadVersion(tx: Tx, recordId: string, versionNo: number) {
    return tx.version.findUnique({
      where: { recordId_versionNo: { recordId, versionNo } },
      include: {
        creator: { select: { id: true, displayName: true } },
        photos: { orderBy: { position: 'asc' }, include: { photo: true } },
      },
    });
  }

  // ------------------------------------------------- GET /records/:lotNo/versions

  async history(
    p: Principal,
    area: AreaContext | null,
    lotNo: string,
  ): Promise<VersionHistoryResponseDto> {
    if (!area) throw new DomainError('LOT_NOT_FOUND');
    const { record, versions } = await this.prisma.withRls(this.ctx(p), async (tx) => {
      const record = await this.record(tx, lotNo);
      const versions = await tx.version.findMany({
        where: { recordId: record.id },
        orderBy: { versionNo: 'desc' },
        include: {
          creator: { select: { id: true, displayName: true } },
          photos: { select: { photoId: true } },
        },
      });
      return { record, versions };
    });

    const changes = photoChanges(
      versions.map((v) => ({ versionNo: v.versionNo, photoIds: v.photos.map((x) => x.photoId) })),
    );
    return {
      lotNo: record.lotNo,
      area: record.area,
      currentVersionNo: record.currentVersionNo,
      versions: versions.map((v) => ({
        versionNo: v.versionNo,
        createdAt: v.createdAt.toISOString(),
        createdBy: v.creator,
        photoCount: v.photoCount,
        added: changes.get(v.versionNo)?.added ?? 0,
        removed: changes.get(v.versionNo)?.removed ?? 0,
        reason: v.reason,
      })),
    };
  }

  // ---------------------------------------------- GET /records/:lotNo/versions/:n

  async version(
    p: Principal,
    area: AreaContext | null,
    lotNo: string,
    versionNo: number,
  ): Promise<VersionResponseDto> {
    if (!area) throw new DomainError('LOT_NOT_FOUND');
    const { record, version } = await this.prisma.withRls(this.ctx(p), async (tx) => {
      const record = await this.record(tx, lotNo);
      const version = await this.loadVersion(tx, record.id, versionNo);
      if (!version) throw new DomainError('NOT_FOUND', `Version ${versionNo} does not exist.`);
      return { record, version };
    });

    // Presigning is local HMAC work: no S3 round trip per photo.
    const detail: VersionDetail = {
      versionNo: version.versionNo,
      createdAt: version.createdAt.toISOString(),
      createdBy: version.creator,
      reason: version.reason,
      areaRulesVersion: version.areaRulesVersion,
      photos: await Promise.all(
        version.photos.map(async (vp) => ({
          photoId: vp.photo.id,
          position: vp.position,
          contentType: vp.photo.contentType as PhotoContentType,
          width: vp.photo.width,
          height: vp.photo.height,
          takenAt: vp.photo.takenAt?.toISOString() ?? null,
          url: await this.store.presignGet(vp.photo.s3Key, PRESIGN_GET_TTL_SECONDS),
        })),
      ),
    };
    return {
      lotNo: record.lotNo,
      area: record.area,
      currentVersionNo: record.currentVersionNo,
      version: detail,
      urlsExpireAt: new Date(Date.now() + PRESIGN_GET_TTL_SECONDS * 1000).toISOString(),
    };
  }

  // ------------------------------------------------------ POST /records/:lotNo/export

  /**
   * Zip of one version (the current one by default), written to `exports/` in the photo
   * bucket (deleted by lifecycle after EXPORT_EXPIRY_DAYS) and handed out as a presigned GET.
   * Synchronous: a version holds at most 50 photos (MAX_PHOTOS_PER_VERSION_CEILING).
   */
  async export(
    p: Principal,
    area: AreaContext | null,
    lotNo: string,
    requestedVersion: number | undefined,
  ): Promise<ExportResponseDto> {
    if (!area) throw new DomainError('LOT_NOT_FOUND');
    const { record, version } = await this.prisma.withRls(this.ctx(p), async (tx) => {
      const record = await this.record(tx, lotNo);
      const n = requestedVersion ?? record.currentVersionNo;
      const version = await this.loadVersion(tx, record.id, n);
      if (!version) throw new DomainError('NOT_FOUND', `Version ${n} does not exist.`);
      return { record, version };
    });

    const files = version.photos.map((vp) => ({
      vp,
      name: exportPhotoName(record.lotNo, version.versionNo, vp.position, vp.photo.contentType),
    }));
    const entries = await mapLimit(files, EXPORT_FETCH_CONCURRENCY, async ({ vp, name }) => {
      const data = await this.store.get(vp.photo.s3Key);
      if (!data) {
        this.logger.error({ msg: 'ExportPhotoMissing', photoId: vp.photo.id, userId: p.userId });
        throw new DomainError('INTERNAL', 'A photo file is missing. Contact support.');
      }
      return { name, data, modifiedAt: vp.photo.takenAt ?? vp.photo.createdAt };
    });
    const manifest = csv([
      [
        'lot_no',
        'area_code',
        'version_no',
        'saved_by',
        'saved_at',
        'reason',
        'file',
        'position',
        'taken_at',
        'sha256',
        'bytes',
      ],
      ...files.map(({ vp, name }) => [
        record.lotNo,
        record.area.code,
        version.versionNo,
        version.creator.displayName,
        version.createdAt.toISOString(),
        version.reason,
        name,
        vp.position + 1,
        vp.photo.takenAt?.toISOString() ?? null,
        vp.photo.sha256,
        vp.photo.bytes,
      ]),
    ]);
    const zip = createZip([
      ...entries,
      { name: 'manifest.csv', data: Buffer.from(manifest, 'utf8'), modifiedAt: version.createdAt },
    ]);

    const fileName = exportZipName(record.lotNo, version.versionNo);
    // Server-built path (never from the client), filed under the Lot's own Area.
    const key = `exports/${record.area.code}/${record.lotNo}/${uuidv7()}.zip`;
    await this.store.put(key, zip, 'application/zip');
    const url = await this.store.presignGet(key, PRESIGN_GET_TTL_SECONDS, {
      downloadName: fileName,
    });

    this.logger.log({
      msg: 'ExportCreated',
      areaCode: record.area.code,
      versionNo: version.versionNo,
      photoCount: files.length,
      bytes: zip.length,
      userId: p.userId,
    });
    return {
      url,
      expiresAt: new Date(Date.now() + PRESIGN_GET_TTL_SECONDS * 1000).toISOString(),
      fileName,
      versionNo: version.versionNo,
      photoCount: files.length,
    };
  }
}

/** Promise.all with at most `limit` calls in flight, results in input order. */
export const mapLimit = async <T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> => {
  const out = new Array<R>(items.length);
  // One shared iterator: each worker takes the next item when it is free.
  const queue = items.entries();
  const worker = async () => {
    for (const [i, item] of queue) out[i] = await fn(item);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
};
