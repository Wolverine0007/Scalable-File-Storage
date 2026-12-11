export interface User {
    id: number;
    name: string;
    email: string;
}

export interface AuthResponse {
    success: boolean;
    message?: string;
    accessToken: string;
    refreshToken: string;
    user: User;
}

export interface RefreshResponse {
    success: boolean;
    message?: string;
    accessToken: string;
    refreshToken: string;
    user: User;
}
