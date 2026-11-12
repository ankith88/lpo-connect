import React, { useState, useEffect } from 'react';
import { 
  X, 
  AlertTriangle, 
  Trash2, 
  Loader2, 
  Building2, 
  MapPin, 
  ShieldAlert, 
  Clock, 
  Calendar 
} from 'lucide-react';
import { 
  deleteSubcustomerFromDatabase, 
  checkSubcustomerCanBeModified, 
  type ActiveOrScheduledJobsCheck 
} from '../utils/databaseManagement';

interface DeleteCustomerModalProps {
  isOpen: boolean;
  onClose: () => void;
  customer: any;
  onDeleted: (customerId: string) => void;
}

const DeleteCustomerModal: React.FC<DeleteCustomerModalProps> = ({
  isOpen,
  onClose,
  customer,
  onDeleted
}) => {
  const [isDeleting, setIsDeleting] = useState(false);
  const [ruleCheck, setRuleCheck] = useState<ActiveOrScheduledJobsCheck | null>(null);
  const [isCheckingRules, setIsCheckingRules] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lpoId = customer?.lpo_id || customer?.lpoId;
  const customerId = customer?.id;

  useEffect(() => {
    if (isOpen && lpoId && customer) {
      setIsCheckingRules(true);
      setError(null);
      setRuleCheck(null);
      checkSubcustomerCanBeModified(lpoId, customer)
        .then((res) => {
          setRuleCheck(res);
        })
        .catch((err) => {
          console.error("Error validating subcustomer deletion rules:", err);
        })
        .finally(() => {
          setIsCheckingRules(false);
        });
    }
  }, [isOpen, lpoId, customer]);

  if (!isOpen || !customer) return null;

  const companyName = customer.companyName || customer.company_name || 'Subcustomer';
  const lpoName = customer.lpoName || (lpoId ? `LPO #${lpoId}` : 'Assigned LPO');
  const location = [customer.city || customer.address?.suburb, customer.state || customer.address?.state]
    .filter(Boolean)
    .join(', ');

  const hasBlockingJobs = ruleCheck !== null && !ruleCheck.canProceed;

  const handleDelete = async () => {
    if (!lpoId || !customerId) {
      setError('Missing LPO or customer identification.');
      return;
    }

    if (hasBlockingJobs) {
      setError(`Cannot delete subcustomer: ${ruleCheck?.reason}`);
      return;
    }

    setIsDeleting(true);
    setError(null);
    try {
      await deleteSubcustomerFromDatabase(lpoId, customerId, customer);
      onDeleted(customerId);
      onClose();
    } catch (err: any) {
      console.error('Error deleting subcustomer from database:', err);
      setError(err?.message || 'Failed to delete subcustomer from database. Please try again.');
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="modal-overlay active">
      <div className="modal-content glass-card fade-in" style={{ maxWidth: '520px' }}>
        <div className="modal-header">
          <div className="header-title" style={{ color: '#dc2626' }}>
            <div className="danger-icon-badge">
              <Trash2 size={20} />
            </div>
            <div>
              <h2 style={{ color: '#1a3d33', margin: 0, fontSize: '1.25rem' }}>Delete Subcustomer</h2>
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
              <span>Verifying active and scheduled job rules...</span>
            </div>
          ) : hasBlockingJobs ? (
            <div className="blocking-rule-banner">
              <div className="blocking-header">
                <ShieldAlert size={20} className="blocking-icon" />
                <div>
                  <strong>Deletion Blocked by Business Rules</strong>
                  <p>
                    This subcustomer cannot be deleted because there are active jobs for today or scheduled recurring jobs linked to them.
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
                Please complete or cancel these jobs/schedules first before permanently deleting this subcustomer from the database.
              </div>
            </div>
          ) : (
            <div className="danger-banner">
              <AlertTriangle size={20} className="danger-alert-icon" />
              <div className="danger-banner-text">
                <strong>This action cannot be undone.</strong>
                <p>
                  You are about to permanently delete <strong>{companyName}</strong> from the database, including all associated customer notes and contact records.
                </p>
              </div>
            </div>
          )}

          <div className="customer-summary-box">
            <div className="summary-row">
              <span className="summary-label">Company Name:</span>
              <strong className="summary-value">{companyName}</strong>
            </div>
            <div className="summary-row">
              <span className="summary-label">Database ID:</span>
              <span className="summary-mono">{customerId}</span>
            </div>
            {customer.companyId && (
              <div className="summary-row">
                <span className="summary-label">NetSuite ID:</span>
                <span className="summary-mono">{customer.companyId}</span>
              </div>
            )}
            <div className="summary-row">
              <span className="summary-label">Linked LPO:</span>
              <span className="summary-value" style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <Building2 size={13} style={{ color: 'var(--ink)' }} />
                {lpoName}
              </span>
            </div>
            {location && (
              <div className="summary-row">
                <span className="summary-label">Location:</span>
                <span className="summary-value" style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <MapPin size={13} style={{ color: 'var(--ink)' }} />
                  {location}
                </span>
              </div>
            )}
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
              disabled={isDeleting || isCheckingRules || hasBlockingJobs}
              style={{
                opacity: hasBlockingJobs ? 0.45 : 1,
                cursor: hasBlockingJobs ? 'not-allowed' : 'pointer'
              }}
            >
              {isDeleting ? (
                <>
                  <Loader2 size={16} className="spin-icon" />
                  <span>Deleting...</span>
                </>
              ) : (
                <>
                  <Trash2 size={16} />
                  <span>Permanently Delete</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      <style>{`
        .danger-icon-badge {
          width: 38px;
          height: 38px;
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

        .customer-summary-box {
          background: rgba(26, 61, 51, 0.03);
          border: 1px solid rgba(26, 61, 51, 0.08);
          border-radius: 14px;
          padding: 14px 16px;
          display: flex;
          flex-direction: column;
          gap: 8px;
        }
        .summary-row {
          display: flex;
          justify-content: space-between;
          align-items: center;
          font-size: 0.85rem;
          gap: 12px;
        }
        .summary-label {
          color: var(--ink-soft);
          font-weight: 600;
        }
        .summary-value {
          color: var(--ink);
          font-weight: 700;
          text-align: right;
        }
        .summary-mono {
          font-family: monospace;
          background: rgba(0, 0, 0, 0.06);
          padding: 2px 6px;
          border-radius: 4px;
          font-size: 0.78rem;
          color: var(--ink);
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

export default DeleteCustomerModal;
