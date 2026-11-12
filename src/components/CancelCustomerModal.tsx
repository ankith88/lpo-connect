import React, { useState, useEffect } from 'react';
import { 
  X, 
  AlertTriangle, 
  RefreshCw, 
  MessageSquare, 
  Trash2, 
  ShieldAlert, 
  Clock, 
  Calendar,
  Loader2 
} from 'lucide-react';
import { doc, updateDoc, serverTimestamp } from 'firebase/firestore';
import { db } from '../firebase/config';
import { useLpo } from '../context/LpoContext';
import { 
  checkSubcustomerCanBeModified, 
  type ActiveOrScheduledJobsCheck 
} from '../utils/databaseManagement';

interface CancelCustomerModalProps {
  isOpen: boolean;
  onClose: () => void;
  customer: any;
  onUpdate: (updatedCustomer: any) => void;
  onOpenDeleteModal?: (customer: any) => void;
}

const CANCEL_REASONS = [
  "Service no longer required",
  "Switching to another provider",
  "Pricing concerns",
  "Moving location",
  "Dissatisfied with service",
  "Other"
];

const CancelCustomerModal: React.FC<CancelCustomerModalProps> = ({ 
  isOpen, 
  onClose, 
  customer,
  onUpdate,
  onOpenDeleteModal
}) => {
  const { isAdmin, isRealAdmin, isSuperAdmin } = useLpo();
  const isPrivileged = isAdmin || isRealAdmin || isSuperAdmin;
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [ruleCheck, setRuleCheck] = useState<ActiveOrScheduledJobsCheck | null>(null);
  const [isCheckingRules, setIsCheckingRules] = useState(false);

  useEffect(() => {
    if (isOpen && customer?.lpo_id) {
      setIsCheckingRules(true);
      setRuleCheck(null);
      checkSubcustomerCanBeModified(customer.lpo_id, customer)
        .then((res) => {
          setRuleCheck(res);
        })
        .catch((err) => {
          console.error("Error checking customer business rules:", err);
        })
        .finally(() => {
          setIsCheckingRules(false);
        });
    }
  }, [isOpen, customer]);

  const hasBlockingJobs = ruleCheck !== null && !ruleCheck.canProceed;

  const handleCancel = async () => {
    if (!customer?.id || !customer?.lpo_id) return;
    if (!reason) {
      alert("Please select a reason for cancellation.");
      return;
    }

    setIsSaving(true);
    try {
      // Re-verify business rules prior to executing cancellation
      const recheck = await checkSubcustomerCanBeModified(customer.lpo_id, customer);
      if (!recheck.canProceed) {
        setRuleCheck(recheck);
        alert(`Cannot cancel customer: ${recheck.reason}. All active and scheduled jobs must be resolved first.`);
        setIsSaving(false);
        return;
      }

      const customerRef = doc(db, `lpo/${customer.lpo_id}/customers`, customer.id);
      
      const updates: any = {
        status: 'cancelled',
        cancellationReason: reason,
        cancellationNotes: notes,
        cancelledAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      };

      await updateDoc(customerRef, updates);
      
      onUpdate({ ...customer, ...updates });
      onClose();
    } catch (error) {
      console.error("Error cancelling customer:", error);
      alert("Failed to cancel customer. Please try again.");
    } finally {
      setIsSaving(false);
    }
  };

  if (!isOpen || !customer) return null;

  return (
    <div className="modal-overlay active">
      <div className="modal-content glass-card fade-in" style={{ maxWidth: '520px' }}>
        <div className="modal-header">
          <div className="header-title" style={{ color: '#dc2626' }}>
            <Trash2 size={20} />
            <h2>Cancel Customer</h2>
          </div>
          <button className="close-btn" onClick={onClose} disabled={isSaving}>
            <X size={20} />
          </button>
        </div>

        <div className="modal-body">
          {isCheckingRules ? (
            <div className="checking-rules-box">
              <Loader2 size={16} className="spin-icon" />
              <span>Verifying active and scheduled job constraints...</span>
            </div>
          ) : hasBlockingJobs ? (
            <div className="blocking-rule-banner">
              <div className="blocking-header">
                <ShieldAlert size={20} className="blocking-icon" />
                <div>
                  <strong>Cancellation Blocked by Business Rules</strong>
                  <p>
                    This subcustomer cannot be cancelled while they have active jobs for today or scheduled recurring jobs.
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
                Please complete or cancel these jobs/schedules first before cancelling this customer account.
              </div>
            </div>
          ) : (
            <div className="warning-banner">
              <AlertTriangle size={20} />
              <p>You are about to cancel <strong>{customer.companyName || customer.company_name}</strong>. This will mark them as inactive in the system.</p>
            </div>
          )}

          <div className="cancel-form">
            <div className="form-group">
              <label>Reason for Cancellation</label>
              <div className="input-wrapper">
                <AlertTriangle size={16} />
                <select 
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className="premium-select"
                  disabled={hasBlockingJobs || isCheckingRules}
                >
                  <option value="">Select a reason...</option>
                  {CANCEL_REASONS.map(r => (
                    <option key={r} value={r}>{r}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="form-group">
              <label>Additional Notes</label>
              <div className="input-wrapper align-start">
                <MessageSquare size={16} style={{ marginTop: '12px' }} />
                <textarea 
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Provide any additional context for this cancellation..."
                  rows={3}
                  disabled={hasBlockingJobs || isCheckingRules}
                />
              </div>
            </div>
          </div>

          <div className="modal-actions">
            <button 
              className="btn-secondary-glass" 
              onClick={onClose}
              disabled={isSaving}
            >
              Go Back
            </button>
            <button 
              className="btn-danger-premium" 
              onClick={handleCancel}
              disabled={isSaving || isCheckingRules || hasBlockingJobs}
              style={{
                opacity: hasBlockingJobs ? 0.45 : 1,
                cursor: hasBlockingJobs ? 'not-allowed' : 'pointer'
              }}
            >
              {isSaving ? (
                <>
                  <RefreshCw size={18} className="spin" />
                  <span>Cancelling...</span>
                </>
              ) : (
                <span>Confirm Cancellation</span>
              )}
            </button>
          </div>

          {isPrivileged && onOpenDeleteModal && (
            <div className="admin-db-delete-callout">
              <div className="admin-callout-text">
                <span className="admin-badge">ADMIN DATABASE ACTION</span>
                <p>Need to completely delete this subcustomer from the database instead?</p>
              </div>
              <button
                type="button"
                className="btn-admin-purge"
                disabled={hasBlockingJobs || isCheckingRules}
                onClick={() => {
                  onClose();
                  onOpenDeleteModal(customer);
                }}
                style={{
                  opacity: hasBlockingJobs ? 0.45 : 1,
                  cursor: hasBlockingJobs ? 'not-allowed' : 'pointer'
                }}
              >
                <Trash2 size={13} />
                <span>Delete from DB</span>
              </button>
            </div>
          )}
        </div>
      </div>
      
      <style>{`
        .modal-overlay {
          position: fixed; top: 0; left: 0; right: 0; bottom: 0;
          background: rgba(26, 61, 51, 0.4); backdrop-filter: blur(8px);
          display: flex; align-items: center; justify-content: center; z-index: 3000;
          padding: 24px;
        }
        .modal-content { 
          width: 100%; 
          background: white;
          padding: 32px; 
          border-radius: 24px;
          position: relative;
          box-shadow: 0 20px 50px rgba(0,0,0,0.2);
        }
        .modal-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 20px; }
        .header-title { display: flex; align-items: center; gap: 12px; }
        .header-title h2 { font-size: 1.25rem; font-weight: 800; margin: 0; }
        .close-btn { background: transparent; border: none; color: var(--ink-soft); opacity: 0.6; cursor: pointer; }
        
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
          margin-bottom: 20px;
        }
        .spin-icon {
          animation: spin 1s linear infinite;
        }
        @keyframes spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }

        .blocking-rule-banner {
          background: #fff1f2;
          border: 1.5px solid #fecdd3;
          border-left: 4px solid #e11d48;
          padding: 16px;
          border-radius: 14px;
          margin-bottom: 20px;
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

        .warning-banner {
          background: #fef2f2;
          border: 1px solid #fee2e2;
          color: #991b1b;
          padding: 16px;
          border-radius: 12px;
          display: flex;
          gap: 12px;
          margin-bottom: 24px;
          font-size: 0.9rem;
          line-height: 1.5;
        }
        .warning-banner svg { flex-shrink: 0; }

        .cancel-form { display: flex; flex-direction: column; gap: 20px; margin-bottom: 24px; }
        
        .form-group label {
          display: block; 
          font-size: 0.7rem; 
          font-weight: 800; 
          text-transform: uppercase; 
          color: var(--ink-soft); 
          letter-spacing: 0.5px;
          margin-bottom: 8px;
        }
        
        .input-wrapper {
          display: flex;
          align-items: center;
          background: var(--offwhite);
          border: 1px solid rgba(0,0,0,0.05);
          border-radius: 14px;
          padding: 0 16px;
          gap: 12px;
        }
        .input-wrapper.align-start {
          align-items: flex-start;
          padding-top: 4px;
        }
        .input-wrapper svg { color: var(--ink-soft); opacity: 0.6; }
        
        .premium-select {
          width: 100%;
          border: none;
          background: transparent;
          padding: 14px 0;
          font-weight: 600;
          color: var(--ink);
          outline: none;
          cursor: pointer;
        }
        
        textarea {
          width: 100%;
          border: none;
          background: transparent;
          padding: 14px 0;
          font-family: inherit;
          font-weight: 500;
          color: var(--ink);
          outline: none;
          resize: vertical;
        }

        .modal-actions { display: flex; gap: 12px; }
        .btn-secondary-glass {
          flex: 1; padding: 14px; border-radius: 14px;
          border: 1px solid rgba(0,0,0,0.08); background: white;
          color: var(--ink); font-weight: 700; cursor: pointer;
        }
        .btn-danger-premium {
          flex: 1.5; padding: 14px; border-radius: 14px;
          border: none; background: #dc2626;
          color: white; font-weight: 800; cursor: pointer;
          display: flex; align-items: center; justify-content: center; gap: 8px;
          box-shadow: 0 4px 15px rgba(220, 38, 38, 0.3);
          transition: all 0.2s;
        }
        .btn-danger-premium:hover:not(:disabled) {
          background: #b91c1c;
          transform: translateY(-1px);
        }
        .btn-danger-premium:disabled, .btn-secondary-glass:disabled {
          opacity: 0.5;
          cursor: not-allowed;
        }

        .admin-db-delete-callout {
          margin-top: 16px;
          padding: 12px 14px;
          border-radius: 12px;
          background: rgba(220, 38, 38, 0.05);
          border: 1px dashed rgba(220, 38, 38, 0.3);
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
        }
        .admin-badge {
          display: inline-block;
          font-size: 0.62rem;
          font-weight: 800;
          color: #dc2626;
          background: rgba(220, 38, 38, 0.1);
          padding: 2px 6px;
          border-radius: 4px;
          margin-bottom: 2px;
        }
        .admin-callout-text p {
          margin: 0;
          font-size: 0.78rem;
          color: var(--ink-soft);
          font-weight: 600;
        }
        .btn-admin-purge {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          padding: 6px 12px;
          border-radius: 8px;
          border: 1px solid #dc2626;
          background: white;
          color: #dc2626;
          font-size: 0.75rem;
          font-weight: 800;
          cursor: pointer;
          white-space: nowrap;
          transition: all 0.2s;
        }
        .btn-admin-purge:hover:not(:disabled) {
          background: #dc2626;
          color: white;
        }
        .btn-admin-purge:disabled {
          opacity: 0.5;
          cursor: not-allowed;
        }

        .spin { animation: spin 1s linear infinite; }
      `}</style>
    </div>
  );
};

export default CancelCustomerModal;
