import React, { useState, useEffect } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { authApi } from '../api/auth.api';

export default function ResetPassword() {
    const [searchParams] = useSearchParams();
    const initialToken = searchParams.get('token') || '';

    const [manualToken, setManualToken] = useState('');
    const token = initialToken || manualToken;
    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [error, setError] = useState('');
    const [successMessage, setSuccessMessage] = useState('');
    const [loading, setLoading] = useState(false);
    const navigate = useNavigate();

    useEffect(() => {
        if (authApi.isAuthenticated()) {
            navigate('/');
        }
    }, [navigate]);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');
        setSuccessMessage('');

        if (!token.trim()) {
            setError('Reset token is required');
            return;
        }

        if (newPassword.length < 6) {
            setError('Password must contain at least 6 characters');
            return;
        }

        if (newPassword !== confirmPassword) {
            setError('Passwords do not match');
            return;
        }

        setLoading(true);
        try {
            const res = await authApi.resetPassword(token.trim(), newPassword);
            setSuccessMessage(`${res.message} Redirecting to sign in...`);
            setTimeout(() => {
                navigate('/login');
            }, 2000);
        } catch (err: any) {
            setError(err.response?.data?.message || 'Failed to reset password. The link may have expired.');
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="auth-page">
            <div className="auth-card glass-panel">
                <div className="auth-header">
                    <div className="auth-logo">Cloud Vault</div>
                    <div className="auth-subtitle">Choose a new password for your account</div>
                </div>

                {error && <div className="auth-error">{error}</div>}
                {successMessage && (
                    <div
                        className="auth-error"
                        style={{
                            background: 'var(--success-bg)',
                            border: '1px solid rgba(5, 150, 105, 0.25)',
                            color: 'var(--success)'
                        }}
                    >
                        {successMessage}
                    </div>
                )}

                <form onSubmit={handleSubmit}>
                    {!initialToken && (
                        <div className="input-group">
                            <label className="input-label" htmlFor="token">Reset Token</label>
                            <input
                                id="token"
                                type="text"
                                className="input-field"
                                placeholder="Paste reset token"
                                value={manualToken}
                                onChange={(e) => setManualToken(e.target.value)}
                                disabled={loading || !!successMessage}
                            />
                        </div>
                    )}

                    <div className="input-group">
                        <label className="input-label" htmlFor="newPassword">New Password</label>
                        <input
                            id="newPassword"
                            type="password"
                            className="input-field"
                            placeholder="Min 6 characters"
                            value={newPassword}
                            onChange={(e) => setNewPassword(e.target.value)}
                            disabled={loading || !!successMessage}
                        />
                    </div>

                    <div className="input-group">
                        <label className="input-label" htmlFor="confirmPassword">Confirm New Password</label>
                        <input
                            id="confirmPassword"
                            type="password"
                            className="input-field"
                            placeholder="Re-enter new password"
                            value={confirmPassword}
                            onChange={(e) => setConfirmPassword(e.target.value)}
                            disabled={loading || !!successMessage}
                        />
                    </div>

                    <button
                        type="submit"
                        className="btn btn-primary"
                        style={{ width: '100%', marginTop: '10px' }}
                        disabled={loading || !!successMessage}
                    >
                        {loading ? 'Updating Password...' : 'Reset Password'}
                    </button>
                </form>

                <div className="auth-footer">
                    Need a new link?{' '}
                    <Link to="/forgot-password" className="auth-link">
                        Request reset again
                    </Link>
                </div>
            </div>
        </div>
    );
}
