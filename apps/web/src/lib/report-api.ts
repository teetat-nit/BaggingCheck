import type { ExportResponse, VersionHistoryResponse, VersionResponse } from '@bagcheck/contracts';
import { apiGet, apiRequest } from './api.js';

/** Report by Lot (spec section 5, M5). Lot numbers are already normalised by the caller. */
const lotPath = (lotNo: string) => `/records/${encodeURIComponent(lotNo)}`;

export const fetchHistory = (lotNo: string, signal?: AbortSignal) =>
  apiGet<VersionHistoryResponse>(`${lotPath(lotNo)}/versions`, signal);

export const fetchVersion = (lotNo: string, versionNo: number, signal?: AbortSignal) =>
  apiGet<VersionResponse>(`${lotPath(lotNo)}/versions/${versionNo}`, signal);

export const exportZip = (lotNo: string, versionNo: number) =>
  apiRequest<ExportResponse>('POST', `${lotPath(lotNo)}/export`, { body: { versionNo } });
