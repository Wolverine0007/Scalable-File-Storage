import axios from 'axios';
import type { AxiosRequestConfig, InternalAxiosRequestConfig } from 'axios';

// Create central axios instance
const apiClient = axios.create({
    baseURL: '/api',
});

// Flag to track refreshing state
let isRefreshing = false;
// Queue to hold requests that failed with 401 while refreshing is in progress
let failedQueue: Array<{
    resolve: (token: string) => void;
    reject: (error: any) => void;
}> = [];

const processQueue = (error: any, token: string | null = null) => {
    failedQueue.forEach((prom) => {
        if (token) {
            prom.resolve(token);
        } else {
            prom.reject(error);
        }
    });
    failedQueue = [];
};

// Request interceptor to inject Access Token
apiClient.interceptors.request.use(
    (config: InternalAxiosRequestConfig) => {
        const token = localStorage.getItem('accessToken');
        if (token && config.headers) {
            // S3 direct uploads will have a full S3 URL and should not include our bearer token
            const isS3Request = config.url && (config.url.startsWith('http://') || config.url.startsWith('https://')) && !config.url.includes('/api/');
            if (!isS3Request) {
                config.headers.Authorization = `Bearer ${token}`;
            }
        }
        return config;
    },
    (error) => Promise.reject(error)
);

// Response interceptor to intercept 401 errors and refresh token
apiClient.interceptors.response.use(
    (response) => response,
    async (error) => {
        const originalRequest = error.config as AxiosRequestConfig & { _retry?: boolean };

        if (!error.response) {
            return Promise.reject(error);
        }

        // If the request fails with 401 Unauthorized and has not been retried yet
        if (error.response.status === 401 && !originalRequest._retry) {
            
            // If the failure was from the refresh endpoint itself, do not try to refresh again
            if (originalRequest.url === '/auth/refresh') {
                localStorage.removeItem('accessToken');
                localStorage.removeItem('refreshToken');
                localStorage.removeItem('user');
                window.dispatchEvent(new Event('auth_session_expired'));
                return Promise.reject(error);
            }

            if (isRefreshing) {
                // If token refresh is already in progress, queue this request
                return new Promise((resolve, reject) => {
                    failedQueue.push({
                        resolve: (token: string) => {
                            if (originalRequest.headers) {
                                originalRequest.headers.Authorization = `Bearer ${token}`;
                            }
                            resolve(apiClient(originalRequest));
                        },
                        reject: (err: any) => {
                            reject(err);
                        },
                    });
                });
            }

            originalRequest._retry = true;
            isRefreshing = true;

            const refreshToken = localStorage.getItem('refreshToken');

            if (!refreshToken) {
                isRefreshing = false;
                localStorage.removeItem('accessToken');
                localStorage.removeItem('refreshToken');
                localStorage.removeItem('user');
                window.dispatchEvent(new Event('auth_session_expired'));
                return Promise.reject(error);
            }

            try {
                // Create a clean axios instance to call refresh endpoint to avoid recursive interceptors
                const refreshInstance = axios.create({ baseURL: '/api' });
                const response = await refreshInstance.post('/auth/refresh', { refreshToken });

                if (response.data && response.data.accessToken) {
                    const newAccessToken = response.data.accessToken;
                    const newRefreshToken = response.data.refreshToken;

                    localStorage.setItem('accessToken', newAccessToken);
                    localStorage.setItem('refreshToken', newRefreshToken);
                    if (response.data.user) {
                        localStorage.setItem('user', JSON.stringify(response.data.user));
                    }

                    if (originalRequest.headers) {
                        originalRequest.headers.Authorization = `Bearer ${newAccessToken}`;
                    }

                    processQueue(null, newAccessToken);
                    isRefreshing = false;

                    // Retry original request
                    return apiClient(originalRequest);
                } else {
                    throw new Error('No tokens returned from refresh endpoint');
                }
            } catch (refreshError) {
                processQueue(refreshError, null);
                isRefreshing = false;
                localStorage.removeItem('accessToken');
                localStorage.removeItem('refreshToken');
                localStorage.removeItem('user');
                window.dispatchEvent(new Event('auth_session_expired'));
                return Promise.reject(refreshError);
            }
        }

        return Promise.reject(error);
    }
);

export default apiClient;
