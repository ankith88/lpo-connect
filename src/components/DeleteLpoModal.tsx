import React, { useState, useEffect } from 'react';
import { 
  X, 
  AlertTriangle, 
  Trash2, 
  Loader2, 
  Building2, 
  Users, 
  FileText, 
  MapPin, 
  ShieldAlert,
  Clock,
  Calendar
} from 'lucide-react';
import { useLpo, type LpoMetadata } from '../context/LpoContext';
import { 
  deleteLpoFromDatabase, 
  getLpoDeletionImpact, 
  checkLpoCanBeDeleted,
  type LpoDeletionImpact,
  type ActiveOrScheduledJobsCheck
} from '../utils/databaseManagement';

interface DeleteLpoModalProps {
  isOpen: boolean;
  onClose: () => void;
  lpo: LpoMetadata | null;
  onDeleted: (lpoId: string) => void;
}

const DeleteLpoModal: React.FC<DeleteLpoModalProps> = ({
  isOpen,
  onClose,
  lpo,
  onDeleted
}) => {
  const { refreshLpos, exitImpersonation, impersonatedSession } = useLpo();
  const [impact, setImpact] = useState<LpoDeletionImpact | null>(null);
  const [isLoadingImpact, setIsLoadingImpact] = useState(false);
  const [ruleCheck, setRuleCheck] = useState<ActiveOrScheduledJobsCheck | null>(null);
  const [isCheckingRules, setIsCheckingRules] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [confirmationInput, setConfirmationInput] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen && lpo?.id) {
      setConfirmationInput('');
      setError(null);
      setIsLoadingImpact(true);
      setIsCheckingRules(true);
      setRuleCheck(null);

      Promise.all([
        getLpoDeletionImpact(lpo.id),
        checkLpoCanBeDeleted(lpo.id)
      ])
        .then(([impactData, checkData]) => {
          setImpact(impactData);
          setRuleCheck(checkData);
        })
        .catch((err) => {
          console.error("Error loading LPO deletion info:", err);
        })
        .finally(() => {
          setIsLoadingImpact(false);
          setIsCheckingRules(false);
        });
    }
  }, [isOpen, lpo?.id]);

  if (!isOpen || !lpo) return null;

  const lpoName = lpo.name || `LPO #${lpo.id}`;
  const location = [lpo.suburb || lpo.city, lpo.state, lpo.postcode]
    .filter(Boolean)
    .join(', ');

  const hasBlockingJobs = ruleCheck !== null && !ruleCheck.canProceed;

  // Require typing either the LPO ID or "DELETE" (case-insensitive) to confirm
  const isConfirmationMatched = 
    confirmationInput.trim().toUpperCase() === 'DELETE' || 
    confirmationInput.trim() === lpo.id;

  const handleDelete = async () => {
    if (!lpo.id) return;

    if (hasBlockingJobs) {
      setError(`Cannot delete LPO: ${ruleCheck?.reason}`);
      return;
    }

    if (!isConfirmationMatched) {
      setError(`Please type "DELETE" or the LPO ID (${lpo.id}) to confirm.`);
      return;
    }

    setIsDeleting(true);
    setError(null);

    try {
      // If currently impersonating this exact LPO, exit impersonation
      if (impersonatedSession?.lpo_id === lpo.id) {
        exitImpersonation();
      }

      await deleteLpoFromDatabase(lpo.id);
      await refreshLpos();
      onDeleted(lpo.id);
      onClose();
    } catch (err: any) {
      console.error('Error deleting LPO facility from database:', err);
      setError(err?.message || 'Failed to delete LPO from database. Please try again.');
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="modal-overlay active">
      <div className="modal-content glass-card fade-in" style={{ maxWidth: '580px' }}>
        <div className="modal-header">
          <div className="header-title" style={{ color: '#dc2626' }}>
            <div className="lpo-danger-badge">
              <ShieldAlert size={22} />
            </div>
            <div>
              <h2 style={{ color: '#1a3d33', margin: 0, fontSize: '1.25rem' }}>Delete LPO Facility</h2>
              <p style={{ margin: '2px 0 0', fontSize: '0.8rem', color: '#dc2626', fontWeight: 700 }}>
                Permanent Database Removal
              </p>
            </div>
          </div>
          <button className="close-btn" onClick={onClose} disabled={isDeleting}>
            <X size={20} />
          </button>
        </div>

        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {isCheckingRules ? (
            <div className="checking-rules-box">
              <Loader2 size={16} className="spin-icon" />
              <span>Verifying active and scheduled jobs across all subcustomers...</span>
            </div>
          ) : hasBlockingJobs ? (
            <div className="blocking-rule-banner">
              <div className="blocking-header">
                <ShieldAlert size={22} className="blocking-icon" />
                <div>
                  <strong>Deletion Blocked by Business Rules</strong>
                  <p>
                    This LPO facility cannot be deleted because active jobs for today or scheduled recurring jobs exist for this facility or its subcustomers.
                  </p>
                </div>
              </div>
              <div className="blocking-badges">
                {ruleCheck.activeJobsToday.length > 0 && (
                  <div className="rule-badge danger">
                    <Clock size={13} />
                    <span>{ruleCheck.activeJobsToday.length} Active Job(s) For Today</span>
                  </div>
                )}
                {ruleCheck.scheduledJobs.length > 0 && (
                  <div className="rule-badge warning">
                    <Calendar size={13} />
                    <span>{ruleCheck.scheduledJobs.length} Scheduled / Recurring Job(s)</span>
                  </div>
                )}
              </div>
              <div className="blocking-instructions">
                No subcustomers or operations may have active jobs or scheduled jobs before the main LPO can be deleted from the database.
              </div>
            </div>
          ) : (
            <div className="danger-banner">
              <AlertTriangle size={22} className="danger-alert-icon" />
              <div className="danger-banner-text">
                <strong>Permanent Action Warning</strong>
                <p>
                  You are about to delete <strong>{lpoName}</strong> (ID: <code>{lpo.id}</code>) from the database. 
                  This will purge the facility record, all associated subcustomers, and unlink assigned operators.
                </p>
              </div>
            </div>
          )}

          <div className="lpo-impact-card">
            <div className="impact-header">
              <Building2 size={16} />
              <span>FACILITY IMPACT OVERVIEW</span>
            </div>

            <div className="impact-details-grid">
              <div className="impact-stat">
                <Users size={16} className="stat-icon" />
                <div className="stat-info">
                  <span className="stat-num">
                    {isLoadingImpact ? '...' : (impact?.customersCount ?? 0)}
                  </span>
                  <span className="stat-label">Subcustomers Deleted</span>
                </div>
              </div>

              <div className="impact-stat">
                <Building2 size={16} className="stat-icon" />
                <div className="stat-info">
                  <span className="stat-num">
                    {isLoadingImpact ? '...' : (impact?.usersCount ?? 0)}
                  </span>
                  <span className="stat-label">Users Unlinked</span>
                </div>
              </div>

              <div className="impact-stat">
                <FileText size={16} className="stat-icon" />
                <div className="stat-info">
                  <span className="stat-num">
                    {isLoadingImpact ? '...' : (impact?.requestsCount ?? 0)}
                  </span>
                  <span className="stat-label">Job Requests</span>
                </div>
              </div>
            </div>

            {location && (
              <div className="impact-location">
                <MapPin size={13} />
                <span>{location}</span>
              </div>
            )}
          </div>

          <div className="confirm-input-section">
            <label className="confirm-label">
              Type <strong>DELETE</strong> or the LPO ID <code>{lpo.id}</code> to confirm:
            </label>
            <input
              type="text"
              placeholder={hasBlockingJobs ? 'Deletion blocked by active/scheduled jobs' : `Type "DELETE" or "${lpo.id}"`}
              value={confirmationInput}
              onChange={(e) => setConfirmationInput(e.target.value)}
              className="confirm-text-input"
              disabled={isDeleting || hasBlockingJobs || isCheckingRules}
              autoFocus={!hasBlockingJobs}
            />
          </div>

          {error && (
            <div className="error-alert">
              <AlertTriangle size={16} />
              <span>{error}</span>
            </div>
          )}

          <div className="modal-actions" style={{ marginTop: '8px' }}>
            <button
              type="button"
              className="btn-cancel"
              onClick={onClose}
              disabled={isDeleting}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn-danger-confirm"
              onClick={handleDelete}
              disabled={!isConfirmationMatched || isDeleting || hasBlockingJobs || isCheckingRules}
              style={{
                opacity: (!isConfirmationMatched || hasBlockingJobs || isCheckingRules) ? 0.45 : 1,
                cursor: (!isConfirmationMatched || hasBlockingJobs || isCheckingRules) ? 'not-allowed' : 'pointer'
              }}
            >
              {isDeleting ? (
                <>
                  <Loader2 size={16} className="spin-icon" />
                  <span>Deleting Facility...</span>
                </>
              ) : (
                <>
                  <Trash2 size={16} />
                  <span>Permanently Delete LPO</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      <style>{`
        .lpo-danger-badge {
          width: 40px;
          height: 40px;
          border-radius: 12px;
          background: rgba(220, 38, 38, 0.12);
          display: flex;
          align-items: center;
          justify-content: center;
          color: #dc2626;
        }

        .checking-rules-box {
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 12px 14px;
          background: rgba(26, 61, 51, 0.05);
          border-radius: 12px;
          color: var(--ink-soft);
          font-size: 0.85rem;
          font-weight: 600;
        }

        .blocking-rule-banner {
          background: #fff1f2;
          border: 1.5px solid #fecdd3;
          border-left: 4px solid #e11d48;
          padding: 16px;
          border-radius: 14px;
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .blocking-header {
          display: flex;
          align-items: flex-start;
          gap: 10px;
        }
        .blocking-icon {
          color: #e11d48;
          flex-shrink: 0;
          margin-top: 2px;
        }
        .blocking-header strong {
          color: #9f1239;
          font-size: 0.92rem;
          display: block;
          margin-bottom: 2px;
        }
        .blocking-header p {
          margin: 0;
          font-size: 0.82rem;
          color: #881337;
          line-height: 1.45;
        }
        .blocking-badges {
          display: flex;
          flex-wrap: wrap;
          gap: 8px;
          margin-top: 4px;
        }
        .rule-badge {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 4px 10px;
          border-radius: 6px;
          font-size: 0.75rem;
          font-weight: 700;
        }
        .rule-badge.danger {
          background: #fee2e2;
          color: #b91c1c;
        }
        .rule-badge.warning {
          background: #fef3c7;
          color: #b45309;
        }
        .blocking-instructions {
          font-size: 0.78rem;
          color: #9f1239;
          font-weight: 600;
          background: rgba(225, 29, 72, 0.08);
          padding: 6px 10px;
          border-radius: 8px;
        }

        .danger-banner {
          display: flex;
          align-items: flex-start;
          gap: 12px;
          background: #fef2f2;
          border: 1px solid #fee2e2;
          border-left: 4px solid #dc2626;
          padding: 14px;
          border-radius: 12px;
        }
        .danger-alert-icon {
          color: #dc2626;
          flex-shrink: 0;
          margin-top: 2px;
        }
        .danger-banner-text strong {
          color: #991b1b;
          font-size: 0.88rem;
          display: block;
          margin-bottom: 4px;
        }
        .danger-banner-text p {
          margin: 0;
          font-size: 0.82rem;
          color: #7f1d1d;
          line-height: 1.45;
        }

        .lpo-impact-card {
          background: rgba(26, 61, 51, 0.03);
          border: 1px solid rgba(26, 61, 51, 0.08);
          border-radius: 14px;
          padding: 14px 16px;
          display: flex;
          flex-direction: column;
          gap: 12px;
        }
        .impact-header {
          display: flex;
          align-items: center;
          gap: 8px;
          font-size: 0.72rem;
          font-weight: 800;
          color: var(--ink-soft);
          letter-spacing: 0.06em;
        }
        .impact-details-grid {
          display: grid;
          grid-template-columns: repeat(3, 1fr);
          gap: 10px;
        }
        .impact-stat {
          display: flex;
          align-items: center;
          gap: 10px;
          background: white;
          padding: 10px 12px;
          border-radius: 10px;
          border: 1px solid rgba(0, 0, 0, 0.05);
        }
        .stat-icon {
          color: var(--ink-soft);
          flex-shrink: 0;
        }
        .stat-info {
          display: flex;
          flex-direction: column;
        }
        .stat-num {
          font-size: 1.15rem;
          font-weight: 800;
          color: var(--ink);
          line-height: 1.1;
        }
        .stat-label {
          font-size: 0.68rem;
          color: var(--ink-soft);
          font-weight: 600;
        }
        .impact-location {
          display: flex;
          align-items: center;
          gap: 6px;
          font-size: 0.8rem;
          color: var(--ink-soft);
          font-weight: 600;
          padding-top: 4px;
          border-top: 1px dashed rgba(0, 0, 0, 0.08);
        }

        .confirm-input-section {
          display: flex;
          flex-direction: column;
          gap: 8px;
        }
        .confirm-label {
          font-size: 0.8rem;
          color: var(--ink);
        }
        .confirm-label code {
          background: rgba(0,0,0,0.06);
          padding: 2px 5px;
          border-radius: 4px;
          font-family: monospace;
          color: #dc2626;
        }
        .confirm-text-input {
          padding: 12px 14px;
          border-radius: 12px;
          border: 1px solid rgba(220, 38, 38, 0.3);
          background: #fffafa;
          font-size: 0.95rem;
          font-weight: 600;
          color: var(--ink);
          outline: none;
          transition: all 0.2s;
        }
        .confirm-text-input:focus:not(:disabled) {
          border-color: #dc2626;
          box-shadow: 0 0 0 3px rgba(220, 38, 38, 0.15);
        }
        .confirm-text-input:disabled {
          opacity: 0.5;
          cursor: not-allowed;
          background: rgba(0, 0, 0, 0.04);
          border-color: rgba(0, 0, 0, 0.1);
        }

        .error-alert {
          background: #fee2e2;
          color: #b91c1c;
          padding: 10px 14px;
          border-radius: 10px;
          font-size: 0.85rem;
          font-weight: 600;
          display: flex;
          align-items: center;
          gap: 8px;
        }

        .btn-cancel {
          flex: 1;
          padding: 12px;
          border-radius: 12px;
          border: 1px solid rgba(0, 0, 0, 0.1);
          background: white;
          color: var(--ink);
          font-weight: 700;
          cursor: pointer;
          transition: all 0.2s;
        }
        .btn-cancel:hover:not(:disabled) {
          background: var(--offwhite);
        }

        .btn-danger-confirm {
          flex: 1.4;
          padding: 12px;
          border-radius: 12px;
          border: none;
          background: #dc2626;
          color: white;
          font-weight: 800;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 8px;
          box-shadow: 0 4px 12px rgba(220, 38, 38, 0.25);
          transition: all 0.2s;
        }
        .btn-danger-confirm:hover:not(:disabled) {
          background: #b91c1c;
          transform: translateY(-1px);
        }
        .btn-danger-confirm:disabled, .btn-cancel:disabled {
          opacity: 0.5;
          cursor: not-allowed;
        }

        .spin-icon {
          animation: spin 1s linear infinite;
        }
        @keyframes spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
      `}</style>
    </div>
  );
};

export default DeleteLpoModal;
