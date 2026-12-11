import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { authApi } from '../api/auth.api';
import { filesApi } from '../api/files.api';
import type { FileRecord } from '../types/file';
import type { UploadState } from '../types/upload';
import { UploadManager, getInterruptedUploads } from '../services/upload.service';
import type { InterruptedUploadMetadata } from '../services/upload.service';
import { formatBytes, formatDate, getMimeIcon } from '../utils/format';

interface ActiveUploadState {
    id: string;
    name: string;
    size: number;
    progress: number;
    status: string;
    partProgressText?: string;
    manager?: UploadManager;
    abortController?: AbortController;
}

export default function Dashboard() {
    const navigate = useNavigate();
    const user = authApi.getCurrentUser();

    // File lists states
    const [files, setFiles] = useState<FileRecord[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');

    // Filters and search states
    const [search, setSearch] = useState('');
    const [category, setCategory] = useState('all');
    const [sortBy, setSortBy] = useState('date_desc');

    // Deletion modal states
    const [fileToDelete, setFileToDelete] = useState<FileRecord | null>(null);
    const [deleting, setDeleting] = useState(false);

    // Upload queue overlay states
    const [activeUploads, setActiveUploads] = useState<ActiveUploadState[]>([]);
    const [showUploadModal, setShowUploadModal] = useState(false);
    const [dragActive, setDragActive] = useState(false);

    // Interrupted upload recovery states
    const [interrupted, setInterrupted] = useState<InterruptedUploadMetadata[]>([]);
    const [reselectedUpload, setReselectedUpload] = useState<InterruptedUploadMetadata | null>(null);

    const fileInputRef = useRef<HTMLInputElement>(null);
    const resumeInputRef = useRef<HTMLInputElement>(null);

    // Redirect to login if unauthenticated
    useEffect(() => {
        if (!authApi.isAuthenticated()) {
            navigate('/login');
        }
    }, [navigate]);

    // Fetch files on mount and when upload events fire
    const fetchFiles = async () => {
        try {
            setError('');
            const data = await filesApi.getFiles();
            setFiles(data.files);
        } catch (err: any) {
            console.error("Fetch files error:", err);
            setError(err.response?.data?.message || 'Failed to load files.');
        } finally {
            setLoading(false);
        }
    };

    const refreshInterrupted = () => {
        setInterrupted(getInterruptedUploads(authApi.getCurrentUser()?.id));
    };

    useEffect(() => {
        fetchFiles();

        // Listen for session expirations from axios interceptor
        const handleSessionExpired = () => {
            alert('Your session has expired. Please sign in again.');
            navigate('/login');
        };

        const handleUploadCompleted = (e: any) => {
            fetchFiles();
            // Remove from active upload list once completed
            setTimeout(() => {
                setActiveUploads(prev => prev.filter(u => u.name !== e.detail?.fileName));
            }, 3000);
        };

        window.addEventListener('auth_session_expired', handleSessionExpired);
        window.addEventListener('file_upload_completed', handleUploadCompleted);

        // Check for interrupted uploads belonging to the current user
        refreshInterrupted();

        return () => {
            window.removeEventListener('auth_session_expired', handleSessionExpired);
            window.removeEventListener('file_upload_completed', handleUploadCompleted);
        };
    }, [navigate, user?.id]);

    // Handle logout
    const handleLogout = async () => {
        activeUploads.forEach((u) => {
            u.manager?.pause();
            u.abortController?.abort();
        });
        await authApi.logout();
        navigate('/login');
    };

    // Category matcher helper
    const matchesCategory = (file: FileRecord, cat: string) => {
        if (cat === 'all') return true;
        const mime = file.mime_type.toLowerCase();
        if (cat === 'image') return mime.startsWith('image/');
        if (cat === 'video') return mime.startsWith('video/');
        if (cat === 'audio') return mime.startsWith('audio/');
        if (cat === 'document') return mime.startsWith('text/') || mime === 'application/pdf' || mime.includes('excel') || mime.includes('spreadsheet') || mime.includes('csv') || mime.includes('word') || mime.includes('document');
        if (cat === 'archive') return mime.includes('zip') || mime.includes('tar') || mime.includes('rar') || mime.includes('compressed');
        return true;
    };

    // Filter, search, and sort the file list
    const filteredFiles = files
        .filter(file => file.file_name.toLowerCase().includes(search.toLowerCase()))
        .filter(file => matchesCategory(file, category))
        .sort((a, b) => {
            if (sortBy === 'name_asc') return a.file_name.localeCompare(b.file_name);
            if (sortBy === 'name_desc') return b.file_name.localeCompare(a.file_name);
            if (sortBy === 'date_asc') return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
            if (sortBy === 'date_desc') return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
            if (sortBy === 'size_asc') return a.file_size - b.file_size;
            if (sortBy === 'size_desc') return b.file_size - a.file_size;
            return 0;
        });

    // Compute stats
    const totalFiles = files.length;
    const totalStorage = files.reduce((sum, f) => sum + f.file_size, 0);

    // Delete trigger
    const handleDeleteClick = (file: FileRecord) => {
        setFileToDelete(file);
    };

    const confirmDelete = async () => {
        if (!fileToDelete) return;
        setDeleting(true);
        try {
            await filesApi.deleteFile(fileToDelete.id);
            setFiles(prev => prev.filter(f => f.id !== fileToDelete.id));
            setFileToDelete(null);
        } catch (err: any) {
            alert(err.response?.data?.message || 'Failed to delete file');
        } finally {
            setDeleting(false);
        }
    };

    // Download trigger
    const handleDownload = async (file: FileRecord) => {
        try {
            const data = await filesApi.getDownloadUrl(file.id);
            // Navigate browser to download URL
            window.location.href = data.downloadUrl;
        } catch (err: any) {
            alert(err.response?.data?.message || 'Failed to download file');
        }
    };

    // Upload queue state update helper
    const handleUploadProgressUpdate = (id: string, updates: Partial<ActiveUploadState>) => {
        setActiveUploads(prev => prev.map(u => u.id === id ? { ...u, ...updates } : u));
    };

    // Initiate file upload workflow
    const handleFileUpload = async (filesList: FileList | null) => {
        if (!filesList || filesList.length === 0) return;

        setShowUploadModal(false);

        for (let i = 0; i < filesList.length; i++) {
            const file = filesList[i];
            const uploadId = Math.random().toString(36).substring(7); // Temporary tracking ID

            // Add to active uploads queue
            setActiveUploads(prev => [
                ...prev,
                {
                    id: uploadId,
                    name: file.name,
                    size: file.size,
                    progress: 0,
                    status: 'initiating'
                }
            ]);

            // File upload path policy: all files upload directly to S3
            if (file.size <= 10 * 1024 * 1024) {
                // Path A: Small file direct upload to S3 via presigned PUT URL
                const abortController = new AbortController();
                handleUploadProgressUpdate(uploadId, { status: 'uploading', abortController });
                try {
                    await filesApi.uploadViaPresignedUrl(
                        file,
                        (progressEvent) => {
                            const progress = Math.min(100, Math.round((progressEvent.loaded * 100) / progressEvent.total));
                            handleUploadProgressUpdate(uploadId, { progress });
                        },
                        abortController.signal
                    );
                    handleUploadProgressUpdate(uploadId, { status: 'completed', progress: 100 });
                    fetchFiles();
                    // Clean after a delay
                    setTimeout(() => {
                        setActiveUploads(prev => prev.filter(u => u.id !== uploadId));
                    }, 3000);
                } catch (err: any) {
                    if (err?.name !== 'CanceledError' && err?.code !== 'ERR_CANCELED') {
                        handleUploadProgressUpdate(uploadId, {
                            status: 'error',
                            progress: 0
                        });
                        console.error("Small file presigned upload error:", err);
                    }
                }
            } else {
                // Path B: Large file parallel, resumable S3 multipart upload
                const onStateChange = (state: UploadState) => {
                    handleUploadProgressUpdate(uploadId, {
                        id: state.uploadId || uploadId, // bind permanent uploadId
                        progress: state.progress,
                        status: state.status === 'error' ? `Error: ${state.errorMessage}` : state.status,
                        partProgressText: state.partProgressText
                    });
                    if (state.status === 'completed') {
                        fetchFiles();
                        // Clean completed item
                        setTimeout(() => {
                            setActiveUploads(prev => prev.filter(u => u.id !== (state.uploadId || uploadId)));
                        }, 3000);
                        refreshInterrupted();
                    }
                };

                const manager = new UploadManager(file, onStateChange, user?.id);
                handleUploadProgressUpdate(uploadId, { manager });
                await manager.start();
                // Refresh interrupted list
                refreshInterrupted();
            }
        }
    };

    // Resume interrupted upload re-selection workflow
    const triggerResumeFileSelection = (metadata: InterruptedUploadMetadata) => {
        setReselectedUpload(metadata);
        if (resumeInputRef.current) {
            resumeInputRef.current.value = '';
            resumeInputRef.current.click();
        }
    };

    const handleResumeFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file || !reselectedUpload) return;

        if (file.name !== reselectedUpload.fileName || file.size !== reselectedUpload.fileSize) {
            alert('File mismatch! Please select the exact file that was interrupted.');
            return;
        }

        const uploadId = reselectedUpload.uploadId;
        const key = reselectedUpload.key;
        const totalParts = reselectedUpload.totalParts;

        setReselectedUpload(null);

        // Add to active uploads queue
        setActiveUploads(prev => [
            ...prev,
            {
                id: uploadId,
                name: file.name,
                size: file.size,
                progress: 0,
                status: 'resuming'
            }
        ]);

        const onStateChange = (state: UploadState) => {
            handleUploadProgressUpdate(uploadId, {
                progress: state.progress,
                status: state.status === 'error' ? `Error: ${state.errorMessage}` : state.status,
                partProgressText: state.partProgressText
            });
            if (state.status === 'completed') {
                fetchFiles();
                setTimeout(() => {
                    setActiveUploads(prev => prev.filter(u => u.id !== uploadId));
                }, 3000);
                refreshInterrupted();
            }
        };

        const manager = new UploadManager(file, onStateChange, user?.id);
        handleUploadProgressUpdate(uploadId, { manager });
        await manager.resume(uploadId, key, totalParts);
        refreshInterrupted();
    };

    // Drag-and-drop zone events
    const handleDrag = (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.type === 'dragenter' || e.type === 'dragover') {
            setDragActive(true);
        } else if (e.type === 'dragleave') {
            setDragActive(false);
        }
    };

    const handleDrop = (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        setDragActive(false);
        if (e.dataTransfer.files && e.dataTransfer.files[0]) {
            handleFileUpload(e.dataTransfer.files);
        }
    };

    return (
        <div className="app-container">
            {/* Sidebar */}
            <aside className="sidebar">
                <div className="sidebar-logo">Cloud Vault</div>
                
                <nav>
                    <ul className="sidebar-menu">
                        <li>
                            <a href="#" className="sidebar-link active">
                                📂 My Files
                            </a>
                        </li>
                    </ul>
                </nav>

                <div className="sidebar-user">
                    <div className="user-info">
                        <span className="user-name">{user?.name || 'Loading...'}</span>
                        <span className="user-email">{user?.email || ''}</span>
                    </div>
                    <button onClick={handleLogout} className="btn btn-secondary" style={{ width: '100%' }}>
                        Sign Out
                    </button>
                </div>
            </aside>

            {/* Main Content Area */}
            <main className="main-content">
                
                {/* Dashboard Stats Header */}
                <div className="dashboard-header">
                    <div>
                        <h2>Dashboard</h2>
                        <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginTop: '4px' }}>
                            Securely manage and upload your files
                        </p>
                    </div>
                    <button onClick={() => setShowUploadModal(true)} className="btn btn-primary">
                        ➕ Upload File
                    </button>
                </div>

                {/* Metrics Cards */}
                <div className="metrics-grid">
                    <div className="metric-card glass-panel">
                        <div className="metric-title">Total Files</div>
                        <div className="metric-value">{totalFiles}</div>
                    </div>
                    <div className="metric-card glass-panel">
                        <div className="metric-title">Storage Used</div>
                        <div className="metric-value">{formatBytes(totalStorage)}</div>
                    </div>
                    <div className="metric-card glass-panel">
                        <div className="metric-title">Account Tier</div>
                        <div className="metric-value" style={{ color: 'var(--primary)' }}>Premium</div>
                    </div>
                </div>

                {/* Interrupted upload recovery alert section */}
                {interrupted.length > 0 && (
                    <div className="glass-panel" style={{ padding: '20px', marginBottom: '30px', borderLeft: '4px solid var(--warning)' }}>
                        <h4 style={{ color: 'var(--warning)', display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                            ⚠️ Interrupted Uploads Detected
                        </h4>
                        <p style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', marginBottom: '16px' }}>
                            The files below were interrupted. You can re-select the files to resume uploading from where they left off.
                        </p>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                            {interrupted.map((meta) => (
                                <div key={meta.uploadId} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'rgba(255,255,255,0.02)', padding: '12px 16px', borderRadius: '8px', border: '1px solid var(--border-glass)' }}>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', maxWidth: '70%' }}>
                                        <span style={{ fontWeight: 500, fontSize: '0.9rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{meta.fileName}</span>
                                        <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{formatBytes(meta.fileSize)} • Started: {formatDate(meta.createdAt)}</span>
                                    </div>
                                    <button onClick={() => triggerResumeFileSelection(meta)} className="btn btn-secondary btn-sm" style={{ padding: '6px 12px', fontSize: '0.8rem' }}>
                                        Resume Upload
                                    </button>
                                </div>
                            ))}
                        </div>
                        {/* Hidden Inputs for file selections */}
                        <input
                            type="file"
                            ref={resumeInputRef}
                            onChange={handleResumeFileSelected}
                            style={{ display: 'none' }}
                        />
                    </div>
                )}

                {/* File Manager Panel */}
                <div className="manager-panel glass-panel">
                    
                    {/* Filters, search, category header */}
                    <div className="panel-header">
                        <div className="search-bar">
                            <input
                                type="text"
                                className="input-field"
                                placeholder="Search files..."
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                                style={{ paddingRight: '40px' }}
                            />
                            <span style={{ position: 'absolute', right: '16px', top: '12px', color: 'var(--text-secondary)' }}>🔍</span>
                        </div>

                        <div style={{ display: 'flex', gap: '12px' }}>
                            <select
                                className="input-field"
                                value={category}
                                onChange={(e) => setCategory(e.target.value)}
                                style={{ width: '130px', padding: '10px' }}
                            >
                                <option value="all">All Types</option>
                                <option value="image">Images</option>
                                <option value="video">Videos</option>
                                <option value="audio">Audio</option>
                                <option value="document">Documents</option>
                                <option value="archive">Archives</option>
                            </select>

                            <select
                                className="input-field"
                                value={sortBy}
                                onChange={(e) => setSortBy(e.target.value)}
                                style={{ width: '150px', padding: '10px' }}
                            >
                                <option value="date_desc">Date (Newest)</option>
                                <option value="date_asc">Date (Oldest)</option>
                                <option value="name_asc">Name (A-Z)</option>
                                <option value="name_desc">Name (Z-A)</option>
                                <option value="size_desc">Size (Largest)</option>
                                <option value="size_asc">Size (Smallest)</option>
                            </select>
                        </div>
                    </div>

                    {/* Table View */}
                    {loading ? (
                        <div className="empty-state">
                            <div className="empty-icon" style={{ animation: 'spin 1.5s linear infinite' }}>⏳</div>
                            <h3>Loading Vault...</h3>
                        </div>
                    ) : error ? (
                        <div className="empty-state">
                            <div className="empty-icon" style={{ color: 'var(--danger)' }}>❌</div>
                            <h3>Failed to load files</h3>
                            <p className="empty-text">{error}</p>
                            <button onClick={fetchFiles} className="btn btn-secondary">Retry</button>
                        </div>
                    ) : filteredFiles.length === 0 ? (
                        <div className="empty-state">
                            <div className="empty-icon">📂</div>
                            <h3>No files found</h3>
                            <p className="empty-text">
                                {search ? 'No files matches your search query' : 'Upload your first file to get started.'}
                            </p>
                            {!search && (
                                <button onClick={() => setShowUploadModal(true)} className="btn btn-primary">
                                    Upload File
                                </button>
                            )}
                        </div>
                    ) : (
                        <div className="file-table-container">
                            <table className="file-table">
                                <thead>
                                    <tr>
                                        <th>Name</th>
                                        <th>Size</th>
                                        <th>Status</th>
                                        <th>Created Date</th>
                                        <th style={{ textAlign: 'right' }}>Actions</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {filteredFiles.map((file) => (
                                        <tr key={file.id}>
                                            <td>
                                                <div className="file-row-name">
                                                    <span className="file-icon">{getMimeIcon(file.mime_type)}</span>
                                                    <span title={file.file_name} style={{ maxWidth: '300px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                        {file.file_name}
                                                    </span>
                                                </div>
                                            </td>
                                            <td style={{ color: 'var(--text-secondary)' }}>
                                                {formatBytes(file.file_size)}
                                            </td>
                                            <td>
                                                <span className={`status-badge status-${file.status.toLowerCase()}`}>
                                                    {file.status}
                                                </span>
                                            </td>
                                            <td style={{ color: 'var(--text-secondary)' }}>
                                                {formatDate(file.created_at)}
                                            </td>
                                            <td style={{ textAlign: 'right' }}>
                                                <div style={{ display: 'inline-flex', gap: '8px' }}>
                                                    <button
                                                        onClick={() => handleDownload(file)}
                                                        className="action-btn"
                                                        title="Download File"
                                                        disabled={file.status !== 'completed'}
                                                    >
                                                        📥
                                                    </button>
                                                    <button
                                                        onClick={() => handleDeleteClick(file)}
                                                        className="action-btn action-btn-danger"
                                                        title="Delete File"
                                                    >
                                                        🗑️
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}
                </div>

                {/* Upload Modal (Drag and Drop / Select) */}
                {showUploadModal && (
                    <div className="modal-backdrop" onClick={() => setShowUploadModal(false)}>
                        <div className="modal-content glass-panel" onClick={(e) => e.stopPropagation()}>
                            <h3 className="modal-title">Upload new file</h3>
                            
                            <div 
                                className={`dropzone ${dragActive ? 'active' : ''}`}
                                onDragEnter={handleDrag}
                                onDragLeave={handleDrag}
                                onDragOver={handleDrag}
                                onDrop={handleDrop}
                                onClick={() => fileInputRef.current?.click()}
                            >
                                <div className="dropzone-icon">📤</div>
                                <h4>Drag & drop your file here</h4>
                                <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginTop: '6px' }}>
                                    or click to browse from files
                                </p>
                                <p style={{ color: 'var(--text-muted)', fontSize: '0.75rem', marginTop: '12px' }}>
                                    All files upload directly to S3. Files &gt; 10MB use parallel resumable chunks.
                                </p>
                            </div>

                            <input
                                type="file"
                                ref={fileInputRef}
                                onChange={(e) => handleFileUpload(e.target.files)}
                                style={{ display: 'none' }}
                                multiple
                            />

                            <div className="modal-actions">
                                <button onClick={() => setShowUploadModal(false)} className="btn btn-secondary">
                                    Cancel
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                {/* Delete Confirmation Modal */}
                {fileToDelete && (
                    <div className="modal-backdrop">
                        <div className="modal-content glass-panel" style={{ maxWidth: '420px' }}>
                            <h3 className="modal-title" style={{ color: 'var(--danger)' }}>Confirm Deletion</h3>
                            <p style={{ color: 'var(--text-secondary)', fontSize: '0.95rem', lineHeight: '1.5' }}>
                                Are you sure you want to delete <strong>{fileToDelete.file_name}</strong>? 
                                This will permanently remove the file from secure cloud storage and S3.
                            </p>

                            <div className="modal-actions">
                                <button onClick={() => setFileToDelete(null)} className="btn btn-secondary" disabled={deleting}>
                                    Cancel
                                </button>
                                <button onClick={confirmDelete} className="btn btn-danger" disabled={deleting}>
                                    {deleting ? 'Deleting...' : 'Delete Permanently'}
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                {/* Uploads Queue Viewer (Bottom Right Floating Panel) */}
                {activeUploads.length > 0 && (
                    <div className="upload-queue-overlay glass-panel">
                        <div className="queue-header">
                            <span style={{ fontWeight: 600, fontSize: '0.95rem' }}>Upload Queue ({activeUploads.length})</span>
                            <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Direct S3 Upload</span>
                        </div>

                        <div className="queue-items">
                            {activeUploads.map((upload) => (
                                <div key={upload.id} className="queue-item">
                                    <div className="queue-item-info">
                                        <div className="queue-item-details">
                                            <span className="queue-item-name">{upload.name}</span>
                                            <span className="queue-item-meta">
                                                {formatBytes(upload.size)} • {upload.partProgressText ? upload.partProgressText : upload.status}
                                            </span>
                                        </div>

                                        <div className="queue-item-actions">
                                            {/* Pause/Resume buttons for multipart manager */}
                                            {upload.manager && upload.status.startsWith('uploading') && (
                                                <button
                                                    onClick={() => upload.manager?.pause()}
                                                    className="action-btn"
                                                    title="Pause Upload"
                                                    style={{ padding: '2px 6px', fontSize: '0.85rem' }}
                                                >
                                                    ⏸️
                                                </button>
                                            )}
                                            {upload.manager && upload.status === 'paused' && (
                                                <button
                                                    onClick={() => upload.manager?.resume(upload.id, upload.manager.key, upload.manager.totalParts)}
                                                    className="action-btn"
                                                    title="Resume Upload"
                                                    style={{ padding: '2px 6px', fontSize: '0.85rem' }}
                                                >
                                                    ▶️
                                                </button>
                                            )}
                                            {/* Abort/Cancel upload */}
                                            {upload.status !== 'completed' && !upload.status.startsWith('completed') && (
                                                <button
                                                    onClick={async () => {
                                                        if (confirm(`Cancel upload of ${upload.name}? Uploaded parts will be discarded.`)) {
                                                            if (upload.manager) {
                                                                await upload.manager.cancel();
                                                                refreshInterrupted();
                                                            } else if (upload.abortController) {
                                                                upload.abortController.abort();
                                                            }
                                                            setActiveUploads(prev => prev.filter(u => u.id !== upload.id));
                                                        }
                                                    }}
                                                    className="action-btn action-btn-danger"
                                                    title="Cancel Upload"
                                                    style={{ padding: '2px 6px', fontSize: '0.85rem' }}
                                                >
                                                    ❌
                                                </button>
                                            )}
                                        </div>
                                    </div>

                                    <div className="progress-bar-container">
                                        <div 
                                            className={`progress-bar-fill ${upload.status.toLowerCase().includes('error') ? 'progress-bar-fill-error' : ''}`}
                                            style={{ width: `${upload.progress}%` }}
                                        />
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

            </main>
        </div>
    );
}
