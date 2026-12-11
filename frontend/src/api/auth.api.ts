import apiClient from './client';
import type { AuthResponse, User } from '../types/auth';

export const authApi = {
    async register(name: string, email: string, password: string): Promise<{ success: boolean; message: string }> {
        const response = await apiClient.post('/auth/register', { name, email, password });
        return response.data;
    },

    async login(email: string, password: string): Promise<AuthResponse> {
        const response = await apiClient.post<AuthResponse>('/auth/login', { email, password });
        if (response.data && response.data.accessToken) {
            localStorage.setItem('accessToken', response.data.accessToken);
            localStorage.setItem('refreshToken', response.data.refreshToken);
            localStorage.setItem('user', JSON.stringify(response.data.user));
        }
        return response.data;
    },

    async logout(): Promise<void> {
        const refreshToken = localStorage.getItem('refreshToken');
        if (refreshToken) {
            try {
                await apiClient.post('/auth/logout', { refreshToken });
            } catch (err) {
                console.error("Logout request failed, cleaning local session anyway", err);
            }
        }
        localStorage.removeItem('accessToken');
        localStorage.removeItem('refreshToken');
        localStorage.removeItem('user');
        window.dispatchEvent(new Event('auth_logout'));
    },

    async forgotPassword(email: string): Promise<{ success: boolean; message: string; devResetUrl?: string }> {
        const response = await apiClient.post<{ success: boolean; message: string; devResetUrl?: string }>(
            '/auth/forgot-password',
            { email }
        );
        return response.data;
    },

    async resetPassword(token: string, newPassword: string): Promise<{ success: boolean; message: string }> {
        const response = await apiClient.post<{ success: boolean; message: string }>(
            '/auth/reset-password',
            { token, newPassword }
        );
        return response.data;
    },

    getCurrentUser(): User | null {
        const userStr = localStorage.getItem('user');
        if (!userStr) return null;
        try {
            return JSON.parse(userStr) as User;
        } catch {
            return null;
        }
    },

    isAuthenticated(): boolean {
        return !!localStorage.getItem('accessToken');
    }
};
