export interface FileRecord {
    id: number;
    file_name: string;
    file_size: number;
    mime_type: string;
    status: string;
    created_at: string;
}

export interface FilesResponse {
    success: boolean;
    source: "redis" | "mysql";
    files: FileRecord[];
}

export interface DownloadResponse {
    success: boolean;
    file: {
        id: number;
        fileName: string;
        mimeType: string;
    };
    downloadUrl: string;
}

export interface DeleteResponse {
    success: boolean;
    message: string;
    fileId: number;
}
