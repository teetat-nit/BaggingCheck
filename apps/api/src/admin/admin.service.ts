import { Injectable, Logger } from '@nestjs/common';
import {
  APP_ROLE_FOR_AREA_ROLE,
  type AreaInputProblem,
  type AssignableAreaRole,
  AUDIT_ENTITIES,
  AUDIT_PAGE_SIZE,
  type AuditEntity,
  checkAreaInput,
  normaliseAreaCode,
} from '@bagcheck/contracts';
import type { Principal } from '../auth/principal.js';
import { DomainError } from '../common/http/domain-error.js';
import { isIntegrityViolation, isUniqueViolation } from '../common/prisma/db-errors.js';
import { PrismaService, type Tx } from '../common/prisma/prisma.service.js';
import { auditChanges } from './audit-diff.js';
import type {
  AdminAreaDto,
  AdminAreasResponseDto,
  AdminUsersResponseDto,
  AreaAssignmentsResponseDto,
  AuditResponseDto,
  CreateAreaDto,
  UpdateAreaDto,
} from './dto.js';

const PROBLEM_TEXT: Record<AreaInputProblem, string> = {
  code_format: 'Area code must be 2–10 letters (A–Z) or digits.',
  name_th_required: 'Thai name is required.',
  name_en_required: 'English name is required.',
  name_too_long: 'Names can be at most 100 characters.',
  min_photos_range: 'Minimum photos must be a whole number from 1 to 50.',
  max_photos_range: 'Maximum photos must be a whole number from 1 to 50.',
  min_above_max: 'Minimum photos cannot be more than maximum photos.',
};

const invalid = (problems: AreaInputProblem[]) =>
  new DomainError('VALIDATION_FAILED', problems.map((p) => PROBLEM_TEXT[p]).join(' '), {
    problems,
  });

type AreaRow = Awaited<ReturnType<Tx['area']['findUniqueOrThrow']>> & {
  _count: { records: number };
};

const toDto = (a: AreaRow): AdminAreaDto => ({
  id: a.id,
  code: a.code,
  nameTh: a.nameTh,
  nameEn: a.nameEn,
  status: a.status,
  minPhotos: a.minPhotos,
  maxPhotos: a.maxPhotos,
  reasonRequiredOnUpdate: a.reasonRequiredOnUpdate,
  rulesVersion: a.rulesVersion,
  lotCount: a._count.records,
  createdAt: a.createdAt.toISOString(),
  updatedAt: a.updatedAt.toISOString(),
});

const withCount = { _count: { select: { records: true } } } as const;

/**
 * Area admin (spec sections 1, 5 and 6; ADR-014). Which Area an admin may manage is decided
 * by AreaGuard (`need: 'admin'`, from user_area in the DB). The DB keeps the invariants on its
 * own as well: area_guard locks a used code and refuses deleting a used Area (invariant 5),
 * bumps rules_version on a rule change (invariant 6), and the audit triggers record every
 * change with the acting user from the RLS context (SEC-13). The API cannot write audit_log.
 */
@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(private readonly prisma: PrismaService) {}

  private ctx(p: Principal) {
    return { userId: p.userId, allAreas: p.allAreas };
  }

  // ------------------------------------------------------------------ Areas

  /** Areas the caller administers, retired ones included, by code. */
  async listAreas(p: Principal): Promise<AdminAreasResponseDto> {
    const areas = await this.prisma.withRls(this.ctx(p), (tx) =>
      tx.area.findMany({
        where: { users: { some: { userId: p.userId, role: 'area_admin' } } },
        include: withCount,
        orderBy: { code: 'asc' },
      }),
    );
    return { areas: areas.map(toDto) };
  }

  /** New Area; the creator becomes its Area admin so they can manage it from then on. */
  async createArea(p: Principal, dto: CreateAreaDto): Promise<AdminAreaDto> {
    const input = {
      code: normaliseAreaCode(dto.code),
      nameTh: dto.nameTh,
      nameEn: dto.nameEn,
      minPhotos: dto.minPhotos,
      maxPhotos: dto.maxPhotos,
      reasonRequiredOnUpdate: dto.reasonRequiredOnUpdate,
    };
    const problems = checkAreaInput(input);
    if (problems.length > 0) throw invalid(problems);

    try {
      const area = await this.prisma.withRls(this.ctx(p), async (tx) => {
        const created = await tx.area.create({
          data: {
            code: input.code,
            nameTh: input.nameTh.trim(),
            nameEn: input.nameEn.trim(),
            minPhotos: input.minPhotos,
            maxPhotos: input.maxPhotos,
            reasonRequiredOnUpdate: input.reasonRequiredOnUpdate,
          },
        });
        await tx.userArea.create({
          data: { userId: p.userId, areaId: created.id, role: 'area_admin' },
        });
        return tx.area.findUniqueOrThrow({ where: { id: created.id }, include: withCount });
      });
      this.logger.log({ msg: 'AreaCreated', areaCode: area.code, userId: p.userId });
      return toDto(area);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new DomainError('AREA_CODE_TAKEN', `Area code ${input.code} is already used.`);
      }
      throw err;
    }
  }

  /** Edit, retire (status: retired) or re-activate. Only the fields sent change. */
  async updateArea(p: Principal, areaId: string, dto: UpdateAreaDto): Promise<AdminAreaDto> {
    try {
      const area = await this.prisma.withRls(this.ctx(p), async (tx) => {
        const current = await this.lockArea(tx, areaId);
        const code = dto.code === undefined ? current.code : normaliseAreaCode(dto.code);
        const next = {
          code,
          nameTh: dto.nameTh?.trim() ?? current.nameTh,
          nameEn: dto.nameEn?.trim() ?? current.nameEn,
          minPhotos: dto.minPhotos ?? current.minPhotos,
          maxPhotos: dto.maxPhotos ?? current.maxPhotos,
        };
        const problems = checkAreaInput(next);
        if (problems.length > 0) throw invalid(problems);
        if (code !== current.code && current._count.records > 0) {
          throw lockedCode(current.code, current._count.records);
        }

        await tx.area.update({
          where: { id: areaId },
          data: {
            ...next,
            ...(dto.reasonRequiredOnUpdate === undefined
              ? {}
              : { reasonRequiredOnUpdate: dto.reasonRequiredOnUpdate }),
            ...(dto.status === undefined ? {} : { status: dto.status }),
          },
        });
        return tx.area.findUniqueOrThrow({ where: { id: areaId }, include: withCount });
      });
      this.logger.log({ msg: 'AreaUpdated', areaCode: area.code, userId: p.userId });
      return toDto(area);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new DomainError('AREA_CODE_TAKEN', 'That Area code is already used.');
      }
      // area_guard: a Lot was recorded between our check and the update.
      if (isIntegrityViolation(err)) throw lockedCode(undefined, undefined);
      throw err;
    }
  }

  /** Only an Area no Lot has used; otherwise retire it (invariant 5, spec test 9). */
  async deleteArea(p: Principal, areaId: string): Promise<void> {
    try {
      const code = await this.prisma.withRls(this.ctx(p), async (tx) => {
        const current = await this.lockArea(tx, areaId);
        if (current._count.records > 0) throw inUse(current._count.records);
        // Role rows go first (foreign key); each removal is audited under the Area.
        await tx.userArea.deleteMany({ where: { areaId } });
        await tx.area.delete({ where: { id: areaId } });
        return current.code;
      });
      this.logger.log({ msg: 'AreaDeleted', areaCode: code, userId: p.userId });
    } catch (err) {
      if (isIntegrityViolation(err)) throw inUse(undefined);
      throw err;
    }
  }

  /** The Area row locked for this transaction, with its Lot count. */
  private async lockArea(tx: Tx, areaId: string): Promise<AreaRow> {
    await tx.$queryRaw`SELECT 1 AS locked FROM area WHERE id = ${areaId}::uuid FOR UPDATE`;
    const area = await tx.area.findUnique({ where: { id: areaId }, include: withCount });
    if (!area) throw new DomainError('NOT_FOUND', 'Area not found.');
    return area;
  }

  // ------------------------------------------------------------------ users and roles

  /** Everyone an Area admin can pick from (names only; no email: SEC-14). */
  async listUsers(p: Principal): Promise<AdminUsersResponseDto> {
    const users = await this.prisma.withRls(this.ctx(p), (tx) =>
      tx.appUser.findMany({
        select: {
          id: true,
          displayName: true,
          isActive: true,
          localCredential: { select: { username: true } },
          appRoles: { select: { role: true } },
        },
        orderBy: { displayName: 'asc' },
      }),
    );
    return {
      users: users.map((u) => ({
        id: u.id,
        displayName: u.displayName,
        username: u.localCredential?.username ?? null,
        isActive: u.isActive,
        appRoles: u.appRoles.map((r) => r.role).sort(),
      })),
    };
  }

  async listAssignments(p: Principal, areaId: string): Promise<AreaAssignmentsResponseDto> {
    const rows = await this.prisma.withRls(this.ctx(p), (tx) =>
      tx.userArea.findMany({
        where: { areaId },
        include: {
          user: {
            select: { displayName: true, localCredential: { select: { username: true } } },
          },
        },
        orderBy: [{ role: 'asc' }, { user: { displayName: 'asc' } }],
      }),
    );
    return {
      areaId,
      assignments: rows.map((r) => ({
        userId: r.userId,
        displayName: r.user.displayName,
        username: r.user.localCredential?.username ?? null,
        role: r.role,
        assignedAt: r.createdAt.toISOString(),
      })),
    };
  }

  /**
   * Gives a user a role in the Area (idempotent), plus the matching app role so the screens
   * for it open. Never Area admin (ADR-014: an Area admin cannot create more admins).
   */
  async assign(
    p: Principal,
    areaId: string,
    userId: string,
    role: AssignableAreaRole,
  ): Promise<AreaAssignmentsResponseDto> {
    await this.prisma.withRls(this.ctx(p), async (tx) => {
      const user = await tx.appUser.findUnique({
        where: { id: userId },
        select: { isActive: true },
      });
      if (!user) throw new DomainError('NOT_FOUND', 'User not found.');
      if (!user.isActive) {
        throw new DomainError('VALIDATION_FAILED', 'This user is disabled and cannot be assigned.');
      }
      await tx.userArea.createMany({ data: [{ userId, areaId, role }], skipDuplicates: true });
      await tx.userAppRole.createMany({
        data: [{ userId, role: APP_ROLE_FOR_AREA_ROLE[role] }],
        skipDuplicates: true,
      });
    });
    this.logger.log({ msg: 'AreaRoleAssigned', role, userId: p.userId });
    return this.listAssignments(p, areaId);
  }

  /** Removes one role (idempotent). The app role stays: other Areas may still need it. */
  async unassign(
    p: Principal,
    areaId: string,
    userId: string,
    role: AssignableAreaRole,
  ): Promise<void> {
    await this.prisma.withRls(this.ctx(p), (tx) =>
      tx.userArea.deleteMany({ where: { userId, areaId, role } }),
    );
    this.logger.log({ msg: 'AreaRoleRemoved', role, userId: p.userId });
  }

  // ------------------------------------------------------------------ audit

  /** Changes to the Area and its roles, newest first (written only by DB triggers). */
  async audit(
    p: Principal,
    areaId: string,
    entity: AuditEntity | undefined,
  ): Promise<AuditResponseDto> {
    const { rows, subjects } = await this.prisma.withRls(this.ctx(p), async (tx) => {
      const rows = await tx.auditLog.findMany({
        where: { entityId: areaId, entity: { in: entity ? [entity] : [...AUDIT_ENTITIES] } },
        include: { actor: { select: { id: true, displayName: true } } },
        orderBy: [{ at: 'desc' }, { id: 'desc' }],
        take: AUDIT_PAGE_SIZE,
      });
      const subjectIds = [
        ...new Set(rows.filter((r) => r.entity === 'user_area').map((r) => roleSubject(r))),
      ].filter((id): id is string => !!id);
      const subjects = await tx.appUser.findMany({
        where: { id: { in: subjectIds } },
        select: { id: true, displayName: true },
      });
      return { rows, subjects: new Map(subjects.map((s) => [s.id, s])) };
    });

    return {
      entries: rows.map((r) => {
        const subjectId = r.entity === 'user_area' ? roleSubject(r) : undefined;
        return {
          id: r.id,
          at: r.at.toISOString(),
          actor: r.actor,
          entity: r.entity as AuditEntity,
          entityId: r.entityId,
          action: r.action as 'insert' | 'update' | 'delete',
          subject: subjectId ? (subjects.get(subjectId) ?? null) : null,
          changes: auditChanges(r.before, r.after).filter(
            // The Area and user are already in the entry itself.
            (c) => !(r.entity === 'user_area' && (c.field === 'area_id' || c.field === 'user_id')),
          ),
        };
      }),
    };
  }
}

const roleSubject = (r: { before: unknown; after: unknown }): string | undefined => {
  const pick = (v: unknown) =>
    typeof v === 'object' && v !== null && typeof (v as { user_id?: unknown }).user_id === 'string'
      ? (v as { user_id: string }).user_id
      : undefined;
  return pick(r.after) ?? pick(r.before);
};

const lockedCode = (code: string | undefined, lots: number | undefined) =>
  new DomainError(
    'AREA_CODE_LOCKED',
    `The Area code${code ? ` ${code}` : ''} is part of photo paths and history${
      lots ? ` (${lots} Lots)` : ''
    }, so it cannot change.`,
  );

const inUse = (lots: number | undefined) =>
  new DomainError(
    'AREA_IN_USE',
    `This Area has recorded Lots${lots ? ` (${lots})` : ''}. Retire it instead of deleting.`,
  );
