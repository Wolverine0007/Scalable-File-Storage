import axios from 'axios';
import type { CancelTokenSource } from 'axios';
import { authApi } from '../api/auth.api';
import { multipartApi } from '../api/multipart.api';
import type { UploadState, S3PartRecord } from '../types/upload';
import { formatBytes } from '../utils/format';
import {
    AdaptiveConcurrencyController,
    getNetworkConnection,
    readEnvironmentSnapshot
} from './adaptiveConcurrency';

const LEGACY_ACTIVE_UPLOADS_KEY = 'activeUploadIds';

const getActiveUploadIdsKey = (userId: number) => `${LEGACY_ACTIVE_UPLOADS_KEY}:${userId}`;

function resolveMetadataUserId(meta: Partial<InterruptedUploadMetadata>): number | null {
    if (typeof meta.userId === 'number' && Number.isFinite(meta.userId)) {
        return meta.userId;
    }
    // Fallback for legacy entries without userId: backend key format is `users/${userId}/${fileId}-${fileName}`
    const match = typeof meta.key === 'string' ? meta.key.match(/^users\/(\d+)\//) : null;
    if (match) {
        return Number(match[1]);
    }
    return null;
}

function readUploadIds(storageKey: string): string[] {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
    } catch {
        return [];
    }
}

function writeUploadIds(storageKey: string, ids: string[]): void {
    if (ids.length === 0) {
        localStorage.removeItem(storageKey);
    } else {
        localStorage.setItem(storageKey, JSON.stringify(ids));
    }
}

// Active upload managers registry to access from dashboard
const activeUploads = new Map<string, UploadManager>();

interface CachedPartUrl {
    url: string;
    timestamp: number;
}

export class UploadManager {
    public file: File;
    public uploadId: string = '';
    public key: string = '';
    public totalParts: number = 0;
    public chunkSize: number = 5 * 1024 * 1024; // 5MB
    private maxRetries: number = 3;
    private batchSize: number = 20;

    // Track active requests for cancellation
    private activeRequests = new Map<number, CancelTokenSource>();
    // Track completed parts
    private completedParts = new Map<number, string>();
    // Map partNumber -> CachedPartUrl
    private partUrlsMap = new Map<number, CachedPartUrl>();
    // Coalesce concurrent batch URL requests
    private urlFetchPromise: Promise<void> | null = null;

    private concurrencyController: AdaptiveConcurrencyController | null = null;
    private activeWorkersCount: number = 0;

    private state: UploadState;
    private onStateChange: (state: UploadState) => void;
    private isPaused: boolean = false;
    private userId?: number;

    constructor(file: File, onStateChange: (state: UploadState) => void, userId?: number) {
        this.file = file;
        this.onStateChange = onStateChange;
        this.userId = userId ?? authApi.getCurrentUser()?.id;
        this.state = {
            uploadId: '',
            fileName: file.name,
            fileSize: file.size,
            totalParts: 0,
            completedParts: [],
            status: 'idle',
            progress: 0,
            uploadedBytes: 0,
            partProgressText: `0 / 0 parts (0%)`
        };
    }

    private updateState(updates: Partial<UploadState>) {
        this.state = { ...this.state, ...updates };
        this.onStateChange(this.state);
    }

    public getState(): UploadState {
        return this.state;
    }

    private notifyProgress() {
        const completedCount = this.completedParts.size;
        const progressPercent = this.totalParts > 0 ? Math.round((completedCount / this.totalParts) * 100) : 0;
        const uploadedBytes = Math.min(completedCount * this.chunkSize, this.file.size);
        const currentConcurrency = this.concurrencyController?.getConcurrency();
        const speedBps = this.concurrencyController?.getEstimatedSpeedBps() || 0;
        const remainingBytes = Math.max(0, this.file.size - uploadedBytes);
        const eta = speedBps > 0 ? Math.round(remainingBytes / speedBps) : undefined;

        const partsSummary = `${completedCount} / ${this.totalParts} parts (${progressPercent}%)`;
        const concurrencySuffix = currentConcurrency ? ` • ${currentConcurrency}x` : '';
        const speedSuffix = speedBps > 0 ? ` • ${formatBytes(speedBps, 1)}/s` : '';
        const partProgressText = `${partsSummary}${concurrencySuffix}${speedSuffix}`;

        this.updateState({
            completedParts: Array.from(this.completedParts.keys()),
            progress: progressPercent,
            uploadedBytes,
            partProgressText,
            concurrency: currentConcurrency,
            speed: speedBps > 0 ? speedBps : undefined,
            eta
        });
    }

    // Start a brand-new upload session
    public async start() {
        try {
            this.updateState({ status: 'initiating', progress: 0 });

            // 1. Initiate session on backend
            const session = await multipartApi.initiate(this.file.name, this.file.type || 'application/octet-stream', this.file.size);
            this.uploadId = session.uploadId;
            this.key = session.key;
            this.totalParts = session.totalParts;

            this.updateState({
                uploadId: this.uploadId,
                totalParts: this.totalParts,
                status: 'preparing'
            });

            // Store metadata in localStorage for reload recovery
            this.saveMetadata();

            // Register this manager
            activeUploads.set(this.uploadId, this);

            // 2. Begin uploading chunks with on-demand/batch URL fetching
            await this.uploadChunks();

        } catch (error: any) {
            console.error("Initiate upload error:", error);
            this.updateState({
                status: 'error',
                errorMessage: error.message || 'Failed to initiate upload session'
            });
        }
    }

    // Resume an interrupted session using metadata
    public async resume(uploadId: string, key: string, totalParts: number) {
        try {
            this.uploadId = uploadId;
            this.key = key;
            this.totalParts = totalParts;
            this.isPaused = false;
            this.userId = resolveMetadataUserId({ userId: this.userId, key }) ?? authApi.getCurrentUser()?.id;

            this.updateState({
                uploadId,
                totalParts,
                status: 'resuming',
                progress: 0
            });

            activeUploads.set(uploadId, this);

            // 1. Query progress from server
            const progressInfo = await multipartApi.getProgress(uploadId);
            
            // Map recorded parts
            this.completedParts.clear();
            progressInfo.uploadedParts.forEach((part) => {
                if (part.status === 'uploaded') {
                    this.completedParts.set(part.part_number, part.etag);
                }
            });

            this.notifyProgress();
            this.updateState({ status: 'uploading' });

            // 2. Upload missing chunks
            await this.uploadChunks();

        } catch (error: any) {
            console.error("Resume upload error:", error);
            const msg = error.response?.data?.message || error.message;
            const isExpired = error.response?.status === 404 || error.response?.status === 400;
            if (isExpired && this.uploadId) {
                this.removeMetadata();
            }
            this.updateState({
                status: isExpired ? 'expired' : 'error',
                errorMessage: isExpired 
                    ? 'This upload session expired or was aborted. Please start the upload again.' 
                    : (msg || 'Failed to resume upload session')
            });
        }
    }

    // Pause the upload
    public pause() {
        this.isPaused = true;
        this.updateState({ status: 'paused' });

        // Cancel all active network requests
        this.activeRequests.forEach((source, partNumber) => {
            source.cancel('Upload paused by user');
            console.log(`Cancelled part ${partNumber} request`);
        });
        this.activeRequests.clear();
    }

    // Cancel / Abort the upload completely
    public async cancel() {
        try {
            this.isPaused = true;
            this.updateState({ status: 'aborted' });

            // Cancel active network requests
            this.activeRequests.forEach((source) => source.cancel('Upload aborted by user'));
            this.activeRequests.clear();

            // Notify backend to abort multipart S3 session and clean database
            if (this.uploadId) {
                await multipartApi.abort(this.uploadId);
                activeUploads.delete(this.uploadId);
                this.removeMetadata();
            }
        } catch (error: any) {
            console.error("Abort upload error:", error);
        }
    }

    private resolveUserId(): number | null {
        return resolveMetadataUserId({ userId: this.userId, key: this.key }) ?? authApi.getCurrentUser()?.id ?? null;
    }

    // Save upload metadata for local recovery
    private saveMetadata() {
        const userId = this.resolveUserId();
        const metadata: InterruptedUploadMetadata = {
            uploadId: this.uploadId,
            key: this.key,
            fileName: this.file.name,
            fileSize: this.file.size,
            mimeType: this.file.type,
            totalParts: this.totalParts,
            createdAt: new Date().toISOString(),
            ...(userId !== null ? { userId } : {})
        };
        localStorage.setItem(`upload:${this.uploadId}`, JSON.stringify(metadata));

        const storageKey = userId !== null ? getActiveUploadIdsKey(userId) : LEGACY_ACTIVE_UPLOADS_KEY;
        const activeList = readUploadIds(storageKey);
        if (!activeList.includes(this.uploadId)) {
            activeList.push(this.uploadId);
            writeUploadIds(storageKey, activeList);
        }
    }

    // Clear local storage metadata
    private removeMetadata() {
        localStorage.removeItem(`upload:${this.uploadId}`);
        const userId = this.resolveUserId();
        if (userId !== null) {
            const scopedKey = getActiveUploadIdsKey(userId);
            writeUploadIds(scopedKey, readUploadIds(scopedKey).filter(id => id !== this.uploadId));
        }
        // Also clean up legacy global list if this upload originated from it
        const legacyIds = readUploadIds(LEGACY_ACTIVE_UPLOADS_KEY);
        if (legacyIds.includes(this.uploadId)) {
            writeUploadIds(LEGACY_ACTIVE_UPLOADS_KEY, legacyIds.filter(id => id !== this.uploadId));
        }
    }

    // Ensure a valid presigned URL exists for partNumber (fetches in batch if missing/expired)
    private async getOrFetchPartUrl(partNumber: number, forceRefresh: boolean = false): Promise<string> {
        const TEN_MINUTES_MS = 10 * 60 * 1000;
        const isFresh = (entry?: CachedPartUrl) =>
            !!entry && (Date.now() - entry.timestamp < TEN_MINUTES_MS);

        if (!forceRefresh) {
            const cached = this.partUrlsMap.get(partNumber);
            if (isFresh(cached)) {
                return cached!.url;
            }
            // Wait if another worker is already fetching a batch that may cover partNumber
            if (this.urlFetchPromise) {
                await this.urlFetchPromise;
                const afterWait = this.partUrlsMap.get(partNumber);
                if (isFresh(afterWait)) {
                    return afterWait!.url;
                }
            }
        }

        const fetchBatch = async () => {
            const batch: number[] = [];
            for (let p = partNumber; p < partNumber + this.batchSize && p <= this.totalParts; p++) {
                if (!this.completedParts.has(p) && (forceRefresh || !isFresh(this.partUrlsMap.get(p)))) {
                    batch.push(p);
                }
            }
            if (!batch.includes(partNumber)) {
                batch.push(partNumber);
            }

            console.log(`Fetching presigned URLs batch for uploadId ${this.uploadId}, parts: [${batch.join(', ')}]`);
            const res = await multipartApi.generatePartUrls(this.uploadId, batch);

            const now = Date.now();
            res.partUrls.forEach(item => {
                this.partUrlsMap.set(item.partNumber, {
                    url: item.url,
                    timestamp: now
                });
            });
        };

        // Serialize batch fetches so parallel workers don't issue duplicate overlapping requests
        while (this.urlFetchPromise) {
            await this.urlFetchPromise;
            if (!forceRefresh) {
                const afterWait = this.partUrlsMap.get(partNumber);
                if (isFresh(afterWait)) {
                    return afterWait!.url;
                }
            }
        }

        const pending = fetchBatch();
        this.urlFetchPromise = pending;
        try {
            await pending;
        } finally {
            if (this.urlFetchPromise === pending) {
                this.urlFetchPromise = null;
            }
        }

        const updated = this.partUrlsMap.get(partNumber);
        if (!updated) {
            throw new Error(`Failed to obtain presigned URL for part ${partNumber}`);
        }
        return updated.url;
    }

    // Coordinate chunk upload loop with dynamic adaptive concurrency
    private async uploadChunks() {
        this.updateState({ status: 'uploading' });

        // Build list of parts that need to be uploaded
        const partsToUpload: number[] = [];
        for (let i = 1; i <= this.totalParts; i++) {
            if (!this.completedParts.has(i)) {
                partsToUpload.push(i);
            }
        }

        if (partsToUpload.length === 0) {
            await this.completeUpload();
            return;
        }

        const getSnapshot = () =>
            readEnvironmentSnapshot(
                this.file.size,
                Math.max(1, partsToUpload.length - nextPartIndex),
                activeUploads.size
            );

        let nextPartIndex = 0;
        let hasError = false;
        let lastErrorMessage = '';
        this.activeWorkersCount = 0;

        this.concurrencyController = new AdaptiveConcurrencyController(getSnapshot());
        this.notifyProgress();

        let spawnWorkers = () => {};

        const handleEnvironmentChange = () => {
            if (!this.concurrencyController || this.isPaused || hasError) return;
            this.concurrencyController.refreshEnvironment(getSnapshot());
            spawnWorkers();
        };

        const conn = getNetworkConnection();
        conn?.addEventListener?.('change', handleEnvironmentChange);
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('online', handleEnvironmentChange);
            window.addEventListener('offline', handleEnvironmentChange);
        }

        try {
            await new Promise<void>((resolve) => {
                let settled = false;

                const finishIfDone = () => {
                    if (
                        !settled &&
                        this.activeWorkersCount === 0 &&
                        (this.isPaused || hasError || nextPartIndex >= partsToUpload.length)
                    ) {
                        settled = true;
                        resolve();
                    }
                };

                spawnWorkers = () => {
                    if (settled || !this.concurrencyController) return;
                    while (
                        !this.isPaused &&
                        !hasError &&
                        nextPartIndex < partsToUpload.length &&
                        this.activeWorkersCount < this.concurrencyController.getConcurrency()
                    ) {
                        const partNumber = partsToUpload[nextPartIndex++];
                        this.activeWorkersCount++;

                        this.uploadPartWithRetry(partNumber)
                            .then(() => {
                                this.activeWorkersCount--;
                                if (!this.isPaused && !hasError) {
                                    this.notifyProgress();
                                    spawnWorkers();
                                }
                                finishIfDone();
                            })
                            .catch((err: any) => {
                                this.activeWorkersCount--;
                                if (!axios.isCancel(err)) {
                                    hasError = true;
                                    lastErrorMessage = err.message || `Failed to upload part ${partNumber}`;
                                }
                                finishIfDone();
                            });
                    }
                    finishIfDone();
                };

                spawnWorkers();
            });
        } finally {
            conn?.removeEventListener?.('change', handleEnvironmentChange);
            if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
                window.removeEventListener('online', handleEnvironmentChange);
                window.removeEventListener('offline', handleEnvironmentChange);
            }
        }

        if (this.isPaused) {
            return;
        }

        if (hasError) {
            this.updateState({ status: 'error', errorMessage: lastErrorMessage });
            return;
        }

        // Completion check
        if (this.completedParts.size === this.totalParts) {
            await this.completeUpload();
        }
    }

    // Upload an individual part, retrying if necessary with URL refresh on RequestExpired
    private async uploadPartWithRetry(partNumber: number): Promise<void> {
        let attempt = 0;
        let forceRefreshUrl = false;

        while (attempt < this.maxRetries) {
            if (this.isPaused) return;

            try {
                attempt++;
                await this.uploadPart(partNumber, forceRefreshUrl);
                return; // success
            } catch (err: any) {
                if (axios.isCancel(err) || this.isPaused) {
                    throw err; // bubble up cancellation
                }

                const s3Error = this.parseS3Error(err);
                console.warn(`Part ${partNumber} upload attempt ${attempt} failed:`, s3Error || err.message);

                // Permanent S3 authorization/configuration errors must fail immediately without retrying/refreshing
                const permanentErrorCodes = ['AccessDenied', 'SignatureDoesNotMatch', 'InvalidAccessKeyId', 'InvalidSecurity', 'NoSuchBucket'];
                if (s3Error.code && permanentErrorCodes.includes(s3Error.code)) {
                    throw new Error(`S3 Error [${s3Error.code}]: ${s3Error.message || 'Permanent authorization/configuration error. Check bucket CORS or IAM permissions.'}`);
                }

                // If S3 returned RequestExpired or expired URL error
                const isExpiredUrl = s3Error.code === 'RequestExpired' || (s3Error.is403 && (!s3Error.code || s3Error.code === 'RequestExpired'));
                if (isExpiredUrl) {
                    console.log(`Part ${partNumber} presigned URL expired (${s3Error.code || 'RequestExpired'}). Requesting fresh URL...`);
                    forceRefreshUrl = true; // force fresh URL on next attempt
                } else {
                    forceRefreshUrl = false;
                    this.concurrencyController?.recordFailure();
                }

                if (attempt >= this.maxRetries) {
                    throw new Error(s3Error.message || err.message || `Failed to upload part ${partNumber} after ${this.maxRetries} attempts`);
                }

                // Exponential backoff delay
                const delay = Math.pow(2, attempt) * 1000;
                await new Promise((resolve) => setTimeout(resolve, delay));
            }
        }
    }

    // Helper to parse S3 XML or HTTP error response
    private parseS3Error(err: any): { is403: boolean; code?: string; message?: string } {
        if (!err) return { is403: false };

        const status = err.response?.status;
        const is403 = status === 403;
        let code: string | undefined;
        let message: string | undefined;

        const data = err.response?.data;
        if (typeof data === 'string') {
            const codeMatch = data.match(/<Code>(.*?)<\/Code>/i);
            const msgMatch = data.match(/<Message>(.*?)<\/Message>/i);
            if (codeMatch) code = codeMatch[1];
            if (msgMatch) message = msgMatch[1];
        }

        if (is403 && !message) {
            message = `S3 HTTP 403 Forbidden (${code || 'Presigned URL expired'})`;
        }

        return { is403, code, message };
    }

    // Upload an individual part to S3 (uses Blob slicing for memory efficiency)
    private async uploadPart(partNumber: number, forceRefreshUrl: boolean = false): Promise<void> {
        const presignedUrl = await this.getOrFetchPartUrl(partNumber, forceRefreshUrl);

        // Memory bounded slice: only this 5MB slice is loaded into memory during transfer
        const start = (partNumber - 1) * this.chunkSize;
        const end = Math.min(partNumber * this.chunkSize, this.file.size);
        const chunk = this.file.slice(start, end);

        const cancelTokenSource = axios.CancelToken.source();
        this.activeRequests.set(partNumber, cancelTokenSource);

        try {
            const uploadStartedAt = performance.now();

            // Upload directly to S3 using global axios (bypassing authorization header)
            const s3Response = await axios.put(presignedUrl, chunk, {
                headers: {
                    'Content-Type': '', // Empty string prevents signature mismatch
                },
                cancelToken: cancelTokenSource.token,
            });

            const uploadDurationMs = performance.now() - uploadStartedAt;

            // Extract etag
            const rawEtag = s3Response.headers.etag;
            if (!rawEtag) {
                throw new Error(`ETag header missing from S3 response for part ${partNumber}`);
            }
            const etag = rawEtag.replace(/"/g, '');

            // Record completed part with Node server
            await multipartApi.recordPart(this.uploadId, partNumber, etag);

            this.completedParts.set(partNumber, etag);
            this.concurrencyController?.recordSuccess(chunk.size, uploadDurationMs, this.activeWorkersCount);

        } finally {
            this.activeRequests.delete(partNumber);
        }
    }

    // Complete the multipart upload on the backend
    private async completeUpload() {
        try {
            this.updateState({ status: 'completing' });

            // Sort parts by PartNumber as required by S3 completion
            const partsList: S3PartRecord[] = Array.from(this.completedParts.entries())
                .map(([partNumber, etag]) => ({
                    PartNumber: partNumber,
                    ETag: etag
                }))
                .sort((a, b) => a.PartNumber - b.PartNumber);

            await multipartApi.complete(this.uploadId, this.key, partsList);

            this.updateState({ status: 'completed', progress: 100 });
            this.removeMetadata();
            activeUploads.delete(this.uploadId);

            // Invalidate file listings cache
            window.dispatchEvent(new CustomEvent('file_upload_completed', { detail: { fileName: this.file.name } }));

        } catch (error: any) {
            console.error("Complete upload error:", error);
            this.updateState({
                status: 'error',
                errorMessage: error.response?.data?.message || error.message || 'Failed to complete multipart session'
            });
        }
    }
}

// Helpers to recover and manage uploads globally
export const getActiveUploads = () => activeUploads;

// Helper to query unfinished metadata from localStorage scoped to the current user
export interface InterruptedUploadMetadata {
    uploadId: string;
    key: string;
    fileName: string;
    fileSize: number;
    mimeType: string;
    totalParts: number;
    createdAt: string;
    userId?: number;
}

export const getInterruptedUploads = (userId?: number): InterruptedUploadMetadata[] => {
    const targetUserId = userId ?? authApi.getCurrentUser()?.id;
    if (typeof targetUserId !== 'number' || !Number.isFinite(targetUserId)) {
        return [];
    }

    const candidateIds = new Set<string>([
        ...readUploadIds(getActiveUploadIdsKey(targetUserId)),
        ...readUploadIds(LEGACY_ACTIVE_UPLOADS_KEY)
    ]);

    const results: InterruptedUploadMetadata[] = [];
    candidateIds.forEach((uploadId) => {
        const dataStr = localStorage.getItem(`upload:${uploadId}`);
        if (!dataStr) return;
        try {
            const meta = JSON.parse(dataStr) as InterruptedUploadMetadata;
            if (resolveMetadataUserId(meta) === targetUserId) {
                results.push(meta);
            }
        } catch {
            // Ignore malformed metadata entries
        }
    });
    return results;
};
