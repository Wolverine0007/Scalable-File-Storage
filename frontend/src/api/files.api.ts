import axios from 'axios';
import apiClient from './client';
import type { FilesResponse, DownloadResponse, DeleteResponse, FileRecord } from '../types/file';

export const filesApi = {
    async getFiles(): Promise<FilesResponse> {
        const response = await apiClient.get<FilesResponse>('/files/');
        return response.data;
    },

    async getDownloadUrl(id: number): Promise<DownloadResponse> {
        const response = await apiClient.get<DownloadResponse>(`/files/${id}/download`);
        return response.data;
    },

    async deleteFile(id: number): Promise<DeleteResponse> {
        const response = await apiClient.delete<DeleteResponse>(`/files/${id}`);
        return response.data;
    },

    async uploadViaPresignedUrl(
        file: File,
        onUploadProgress?: (progressEvent: { loaded: number; total: number }) => void,
        signal?: AbortSignal
    ): Promise<{ success: boolean; message: string; file: FileRecord }> {
        const mimeType = file.type || 'application/octet-stream';

        // 1. Get presigned PUT URL from backend (file bytes never touch the Node server)
        const presignRes = await apiClient.post<{
            success: boolean;
            uploadUrl: string;
            key: string;
            mimeType: string;
        }>(
            '/files/presign',
            {
                fileName: file.name,
                mimeType,
                fileSize: file.size
            },
            { signal }
        );

        const { uploadUrl, key, mimeType: signedMimeType } = presignRes.data;

        // 2. Upload directly to S3 using global axios (no backend Authorization header)
        await axios.put(uploadUrl, file, {
            headers: {
                'Content-Type': signedMimeType || mimeType
            },
            signal,
            onUploadProgress: (progressEvent) => {
                if (onUploadProgress) {
                    const total = progressEvent.total || file.size || 1;
                    onUploadProgress({
                        loaded: progressEvent.loaded,
                        total
                    });
                }
            }
        });

        // 3. Confirm upload so backend verifies object via S3 HeadObject and saves DB metadata
        const confirmRes = await apiClient.post<{
            success: boolean;
            message: string;
            file: FileRecord;
        }>(
            '/files/confirm',
            {
                key,
                fileName: file.name
            },
            { signal }
        );

        return confirmRes.data;
    },

    async uploadSingleFile(
        file: File, 
        onUploadProgress?: (progressEvent: any) => void
    ): Promise<{ success: boolean; message: string; file: FileRecord }> {
        const formData = new FormData();
        formData.append('file', file);

        const response = await apiClient.post<{ success: boolean; message: string; file: FileRecord }>(
            '/files/upload', 
            formData, 
            {
                onUploadProgress,
            }
        );
        return response.data;
    }
};
