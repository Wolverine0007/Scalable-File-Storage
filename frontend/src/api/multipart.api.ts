import apiClient from './client';
import type { 
    UploadSessionInfo, 
    GeneratePartsResponse, 
    S3PartRecord, 
    UploadProgressResponse 
} from '../types/upload';
import type { FileRecord } from '../types/file';

export const multipartApi = {
    async initiate(fileName: string, mimeType: string, fileSize: number): Promise<UploadSessionInfo> {
        const response = await apiClient.post<UploadSessionInfo>('/files/multipart/initiate', {
            fileName,
            mimeType,
            fileSize
        });
        return response.data;
    },

    async generatePartUrls(uploadId: string, partNumbers?: number[], partNumber?: number): Promise<GeneratePartsResponse> {
        const response = await apiClient.post<GeneratePartsResponse>('/files/multipart/parts', {
            uploadId,
            ...(partNumbers ? { partNumbers } : {}),
            ...(partNumber ? { partNumber } : {})
        });
        return response.data;
    },

    async recordPart(uploadId: string, partNumber: number, etag: string): Promise<{ success: boolean; message: string; partNumber: number; etag: string }> {
        const response = await apiClient.post<{ success: boolean; message: string; partNumber: number; etag: string }>('/files/multipart/part', {
            uploadId,
            partNumber,
            etag
        });
        return response.data;
    },

    async getProgress(uploadId: string): Promise<UploadProgressResponse> {
        const response = await apiClient.get<UploadProgressResponse>(`/files/multipart/progress/${uploadId}`);
        return response.data;
    },

    async complete(
        uploadId: string, 
        key: string, 
        parts: S3PartRecord[]
    ): Promise<{ 
        success: boolean; 
        message: string; 
        file: FileRecord; 
        s3: { location: string; etag: string } 
    }> {
        const response = await apiClient.post<{ 
            success: boolean; 
            message: string; 
            file: FileRecord; 
            s3: { location: string; etag: string } 
        }>('/files/multipart/complete', {
            uploadId,
            key,
            parts
        });
        return response.data;
    },

    async abort(uploadId: string): Promise<{ success: boolean; message: string }> {
        const response = await apiClient.post<{ success: boolean; message: string }>('/files/multipart/abort', {
            uploadId
        });
        return response.data;
    }
};
