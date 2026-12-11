import React, { useState, useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { authApi } from '../api/auth.api';

export default function ForgotPassword() {
    const [email, setEmail] = useState('');
    const [error, setError] = useState('');
    const [successMessage, setSuccessMessage] = useState('');
    const [devResetPath, setDevResetPath] = useState('');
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
        setDevResetPath('');

        if (!email.trim()) {
            setError('Email is required');
            return;
        }

        setLoading(true);
        try {
            const res = await authApi.forgotPassword(email.trim());
            setSuccessMessage(res.message);

            if (res.devResetUrl) {
                try {
                    const parsed = new URL(res.devResetUrl);
                    setDevResetPath(`${parsed.pathname}${parsed.search}`);
                } catch {
                    setDevResetPath(res.devResetUrl);
                }
            }
        } catch (err: any) {
            setError(err.response?.data?.message || 'Failed to request password reset. Please try again.');
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="auth-page">
            <div className="auth-card glass-panel">
                <div className="auth-header">
                    <div className="auth-logo">Cloud Vault</div>
                    <div className="auth-subtitle">Reset your account password</div>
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
                        <p>{successMessage}</p>
                        {devResetPath && (
                            <p style={{ marginTop: '10px', fontSize: '0.85rem' }}>
                                Dev reset link:{' '}
                                <Link to={devResetPath} className="auth-link" style={{ fontWeight: 600 }}>
                                    Continue to Reset Password →
                                </Link>
                            </p>
                        )}
                    </div>
                )}

                <form onSubmit={handleSubmit}>
                    <div className="input-group">
                        <label className="input-label" htmlFor="email">Email Address</label>
                        <input
                            id="email"
                            type="email"
                            className="input-field"
                            placeholder="name@example.com"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            disabled={loading}
                        />
                    </div>

                    <button
                        type="submit"
                        className="btn btn-primary"
                        style={{ width: '100%', marginTop: '10px' }}
                        disabled={loading}
                    >
                        {loading ? 'Sending...' : 'Send Reset Link'}
                    </button>
                </form>

                <div className="auth-footer">
                    Remember your password?{' '}
                    <Link to="/login" className="auth-link">
                        Back to Sign In
                    </Link>
                </div>
            </div>
        </div>
    );
}
