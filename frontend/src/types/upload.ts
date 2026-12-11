export interface UploadedPart {
    partNumber: number;
    etag: string;
}

export interface S3PartRecord {
    PartNumber: number;
    ETag: string;
}

export interface UploadSessionInfo {
    success: boolean;
    uploadId: string;
    key: string;
    fileName: string;
    fileSize: number;
    mimeType: string;
    totalParts: number;
}

export interface PartUrlInfo {
    partNumber: number;
    url: string;
}

export interface GeneratePartsResponse {
    success: boolean;
    uploadId: string;
    key: string;
    totalParts: number;
    partUrls: PartUrlInfo[];
}

export interface UploadProgressResponse {
    success: boolean;
    uploadId: string;
    key: string;
    fileName: string;
    fileSize: number;
    mimeType: string;
    totalParts: number;
    status: string;
    uploadedParts: {
        part_number: number;
        etag: string;
        status: string;
    }[];
}

export interface UploadState {
    uploadId: string;
    fileName: string;
    fileSize: number;
    totalParts: number;
    completedParts: number[]; // array of part numbers e.g. [1, 2, 5]
    status: 'idle' | 'initiating' | 'preparing' | 'uploading' | 'paused' | 'resuming' | 'completing' | 'completed' | 'error' | 'aborted' | 'expired';
    progress: number; // 0 to 100
    uploadedBytes?: number;
    partProgressText?: string;
    errorMessage?: string;
    speed?: number; // bytes/sec
    eta?: number; // seconds
    concurrency?: number;
}
