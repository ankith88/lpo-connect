// Head Office User Management Page
import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { 
  Users, 
  UserPlus, 
  Search, 
  Mail, 
  Shield, 
  Building2, 
  Trash2, 
  X,
  Lock,
  Key,
  Edit2,
  LogIn,
  PlusCircle,
  CheckCircle2,
  MapPin
} from 'lucide-react';
import DeleteLpoModal from '../../components/DeleteLpoModal';
import type { LpoMetadata } from '../../context/LpoContext';
import { collection, query, getDocs } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functions } from '../../firebase/config';
import { useLpo } from '../../context/LpoContext';
import LoadingScreen from '../../components/LoadingScreen';

interface UserRecord {
  uid: string;
  email: string;
  role: string;
  lpo_id: string;
  lpoName?: string;
  first_name?: string;
  last_name?: string;
  mobile?: string;
}

interface UserManagementProps {
  initialTab?: 'users' | 'lpos';
}

const UserManagement: React.FC<UserManagementProps> = ({ initialTab = 'users' }) => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlTab = searchParams.get('tab') as 'users' | 'lpos' | null;
  const [activeTab, setActiveTab] = useState<'users' | 'lpos'>(
    urlTab === 'lpos' || initialTab === 'lpos' ? 'lpos' : 'users'
  );

  useEffect(() => {
    if (urlTab === 'users' || urlTab === 'lpos') {
      setActiveTab(urlTab);
    } else if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [urlTab, initialTab]);

  const handleTabChange = (tab: 'users' | 'lpos') => {
    setActiveTab(tab);
    setSearchParams({ tab });
  };

  const [deletingLpo, setDeletingLpo] = useState<LpoMetadata | null>(null);
  const [isDeleteLpoModalOpen, setIsDeleteLpoModalOpen] = useState(false);
  const {
    allLpos,
    isAdmin,
    isRealAdmin,
    isImpersonating,
    impersonatedSession,
    loginAsLpo,
    exitImpersonation,
    userData,
    user
  } = useLpo();
  const [users, setUsers] = useState<UserRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isResetModalOpen, setIsResetModalOpen] = useState(false);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [isLoginAsModalOpen, setIsLoginAsModalOpen] = useState(false);
  const [selectedQuickLpoId, setSelectedQuickLpoId] = useState('');
  const [lpoSearchTerm, setLpoSearchTerm] = useState('');
  const [loggingInUid, setLoggingInUid] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  
  const isSuperAdmin =
    userData?.role === 'superadmin' ||
    userData?.uid === 'lwOQ8j5MSIdOiyR0VZ1zEvfpx7A3' ||
    user?.uid === 'lwOQ8j5MSIdOiyR0VZ1zEvfpx7A3';

  const canAccessAdmin = isAdmin || isRealAdmin;

  // New User Form State
  const [newUser, setNewUser] = useState({
    email: '',
    role: 'operator',
    lpo_id: '',
    password: ''
  });

  // Reset Password State
  const [resetTarget, setResetTarget] = useState<UserRecord | null>(null);
  const [newPassword, setNewPassword] = useState('');

  // Edit User State
  const [editTarget, setEditTarget] = useState<UserRecord | null>(null);
  const [editEmail, setEditEmail] = useState('');

  const fetchUsers = async () => {
    setLoading(true);
    try {
      const q = query(collection(db, 'users'));
      const snapshot = await getDocs(q);
      const userList = snapshot.docs.map(doc => {
        const data = doc.data();
        const lpo = allLpos.find(l => l.id === data.lpo_id);
        return {
          uid: doc.id,
          email: data.email || '',
          role: data.role || 'operator',
          lpo_id: data.lpo_id || '',
          lpoName: lpo?.name || (data.lpo_id ? `LPO #${data.lpo_id}` : 'N/A'),
          first_name: data.first_name,
          last_name: data.last_name,
          mobile: data.mobile
        } as UserRecord;
      });
      setUsers(userList);
    } catch (err) {
      console.error("Error fetching users:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (canAccessAdmin) {
      fetchUsers();
    }
  }, [canAccessAdmin, allLpos]);

  const handleLoginAsUserLpo = async (targetUser: UserRecord, destination: '/dashboard' | '/new-job' = '/dashboard') => {
    if (!targetUser.lpo_id) {
      alert("This user does not have an assigned LPO.");
      return;
    }
    setLoggingInUid(targetUser.uid);
    try {
      await loginAsLpo({
        uid: targetUser.uid,
        email: targetUser.email,
        lpo_id: targetUser.lpo_id,
        lpoName: targetUser.lpoName,
        first_name: targetUser.first_name,
        last_name: targetUser.last_name,
        mobile: targetUser.mobile,
      });
      navigate(destination);
    } catch (err) {
      console.error("Error logging in as LPO:", err);
      alert("Failed to switch into LPO account.");
    } finally {
      setLoggingInUid(null);
    }
  };

  const handleQuickLoginByLpoId = async (lpoId: string, destination: '/dashboard' | '/new-job' = '/dashboard') => {
    if (!lpoId) {
      alert("Please select an LPO first.");
      return;
    }
    const targetLpo = allLpos.find(l => l.id === lpoId);
    const matchingUser = users.find(u => u.lpo_id === lpoId);

    setIsSubmitting(true);
    try {
      await loginAsLpo({
        uid: matchingUser?.uid || `lpo_${lpoId}`,
        email: matchingUser?.email || `${(targetLpo?.name || lpoId).toLowerCase().replace(/[^a-z0-9]/g, '.')}@lpo.plus`,
        lpo_id: lpoId,
        lpoName: targetLpo?.name || lpoId,
        first_name: matchingUser?.first_name || targetLpo?.name || 'LPO',
        last_name: matchingUser?.last_name || 'Operator',
        mobile: matchingUser?.mobile,
      });
      setIsLoginAsModalOpen(false);
      navigate(destination);
    } catch (err) {
      console.error("Error logging in as LPO:", err);
      alert("Failed to login as selected LPO.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUser.email || !newUser.password || (newUser.role === 'operator' && !newUser.lpo_id)) {
      alert("Please fill in all required fields including password.");
      return;
    }

    setIsSubmitting(true);
    try {
      if (isSuperAdmin) {
        const adminCreateUser = httpsCallable(functions, 'adminCreateUser');
        await adminCreateUser({
          email: newUser.email,
          password: newUser.password,
          role: newUser.role,
          lpo_id: (newUser.role === 'admin' || newUser.role === 'superadmin') ? '' : newUser.lpo_id
        });
        alert("User account created successfully.");
      } else {
        // Fallback for regular admins (legacy behavior)
        alert("Only Super Admins can create auth-enabled user accounts currently.");
        setIsSubmitting(false);
        return;
      }

      setIsModalOpen(false);
      setNewUser({ email: '', role: 'operator', lpo_id: '', password: '' });
      fetchUsers();
    } catch (err: any) {
      console.error("Error creating user:", err);
      alert(`Failed to create user: ${err.message}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget || !newPassword) return;

    if (newPassword.length < 6) {
      alert("Password must be at least 6 characters long.");
      return;
    }

    setIsSubmitting(true);
    try {
      const adminResetPassword = httpsCallable(functions, 'adminResetPassword');
      await adminResetPassword({
        uid: resetTarget.uid,
        newPassword: newPassword
      });
      
      alert(`Password for ${resetTarget.email} has been reset successfully.`);
      setIsResetModalOpen(false);
      setResetTarget(null);
      setNewPassword('');
    } catch (err: any) {
      console.error("Error resetting password:", err);
      alert(`Failed to reset password: ${err.message}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleUpdateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget || !editEmail) return;

    setIsSubmitting(true);
    try {
      const adminUpdateUser = httpsCallable(functions, 'adminUpdateUser');
      await adminUpdateUser({
        uid: editTarget.uid,
        email: editEmail
      });
      
      alert(`User email has been updated successfully.`);
      setIsEditModalOpen(false);
      setEditTarget(null);
      setEditEmail('');
      fetchUsers();
    } catch (err: any) {
      console.error("Error updating user:", err);
      alert(`Failed to update user: ${err.message}`);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDeleteUser = async (uid: string, email: string) => {
    if (!window.confirm(`Are you sure you want to remove access for ${email}?`)) return;
    
    try {
      const adminDeleteUser = httpsCallable(functions, 'adminDeleteUser');
      await adminDeleteUser({ uid });
      setUsers(users.filter(u => u.uid !== uid));
    } catch (err: any) {
      console.error("Error deleting user:", err);
      alert(`Failed to delete user: ${err?.message || 'Unknown error'}`);
    }
  };

  const isPrivileged = isAdmin || isRealAdmin || isSuperAdmin;

  const filteredUsers = users.filter(u => 
    u.email.toLowerCase().includes(searchTerm.toLowerCase()) ||
    u.lpoName?.toLowerCase().includes(searchTerm.toLowerCase())
  );

  const filteredLpos = allLpos.filter(l => {
    const term = searchTerm.toLowerCase();
    const nameMatch = l.name.toLowerCase().includes(term);
    const idMatch = l.id.toLowerCase().includes(term);
    const suburbMatch = (l.suburb || l.city || '').toLowerCase().includes(term);
    const stateMatch = (l.state || '').toLowerCase().includes(term);
    const postcodeMatch = (l.postcode || l.zip || '').toString().includes(term);
    return nameMatch || idMatch || suburbMatch || stateMatch || postcodeMatch;
  });

  return (
    <div className="user-mgmt-premium">
      <div className="mesh-bg">
        <div className="blob blob-1"></div>
        <div className="blob blob-2"></div>
      </div>

      <div className="content-container">
        <header className="page-header">
          <div className="header-left">
            <div className="title-area">
              <Users className="header-icon" />
              <div>
                <h1>User Management</h1>
                <p>Manage application access for Head Office and LPO personnel.</p>
              </div>
            </div>
          </div>
          <div className="header-right header-actions-group">
            <button
              onClick={() => setIsLoginAsModalOpen(true)}
              className="btn-secondary-action"
              title="Login as any LPO to create and manage jobs on their behalf"
            >
              <LogIn size={18} />
              <span>LOGIN AS LPO</span>
            </button>
            <button onClick={() => setIsModalOpen(true)} className="btn-premium-action">
              <UserPlus size={20} />
              <span>CREATE NEW USER</span>
            </button>
          </div>
        </header>

        {isImpersonating && impersonatedSession && (
          <div className="active-impersonation-card glass-card fade-in">
            <div className="imp-info">
              <div className="imp-badge">
                <CheckCircle2 size={14} />
                <span>ACTIVE LPO SESSION</span>
              </div>
              <div className="imp-details">
                <strong>{impersonatedSession.lpoName || `LPO #${impersonatedSession.lpo_id}`}</strong>
                <span>({impersonatedSession.email})</span>
              </div>
            </div>
            <div className="imp-actions">
              <button
                className="btn-imp-primary"
                onClick={() => navigate('/new-job')}
              >
                <PlusCircle size={15} />
                <span>Create Job for LPO</span>
              </button>
              <button
                className="btn-imp-secondary"
                onClick={() => navigate('/dashboard')}
              >
                <Building2 size={15} />
                <span>Manage Jobs</span>
              </button>
              <button
                className="btn-imp-exit"
                onClick={() => exitImpersonation()}
              >
                <X size={15} />
                <span>Exit LPO Session</span>
              </button>
            </div>
          </div>
        )}

        <div className="admin-tabs-container">
          <button 
            type="button"
            className={`admin-tab-btn ${activeTab === 'users' ? 'active' : ''}`}
            onClick={() => handleTabChange('users')}
          >
            <Users size={16} />
            <span>User Accounts</span>
            <span className="tab-count-pill">{users.length}</span>
          </button>
          <button 
            type="button"
            className={`admin-tab-btn ${activeTab === 'lpos' ? 'active' : ''}`}
            onClick={() => handleTabChange('lpos')}
          >
            <Building2 size={16} />
            <span>LPO Facilities</span>
            <span className="tab-count-pill">{allLpos.length}</span>
          </button>
        </div>

        <div className="glass-card filter-bar">
          <div className="search-pill">
            <Search size={18} />
            <input 
              type="text" 
              placeholder={activeTab === 'users' ? 'Search by email or LPO...' : 'Search LPO by name, ID, suburb, or postcode...'} 
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
        </div>

        {loading ? (
          <LoadingScreen fullScreen={false} message="Syncing Directory" />
        ) : activeTab === 'users' ? (
          <div className="users-table-container glass-card">
            <table className="users-table">
              <thead>
                <tr>
                  <th>User Details</th>
                  <th>Role</th>
                  <th>Assigned LPO</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredUsers.map((u) => {
                  const isCurrentlyImpersonated =
                    isImpersonating &&
                    impersonatedSession?.lpo_id === u.lpo_id &&
                    Boolean(u.lpo_id);

                  return (
                    <tr key={u.uid} className={isCurrentlyImpersonated ? 'impersonated-row' : ''}>
                      <td>
                        <div className="user-cell">
                          <div className={`user-avatar ${u.role}`}>
                            {(u.email?.[0] || 'U').toUpperCase()}
                          </div>
                          <div className="user-info">
                            <span className="user-email">{u.email}</span>
                            <span className="user-id">UID: {u.uid.substring(0, 8)}...</span>
                          </div>
                        </div>
                      </td>
                      <td>
                        <div className={`role-tag ${u.role}`}>
                          {(u.role === 'admin' || u.role === 'superadmin') ? <Shield size={12} /> : <Users size={12} />}
                          <span>{u.role === 'superadmin' ? 'SUPER ADMIN' : u.role.toUpperCase()}</span>
                        </div>
                      </td>
                      <td>
                        <div className="lpo-cell">
                          {(u.role === 'admin' || u.role === 'superadmin') && !u.lpo_id ? (
                            <span className="global-access">Global Access</span>
                          ) : (
                            <>
                              <Building2 size={14} />
                              <span>{u.lpoName}</span>
                            </>
                          )}
                        </div>
                      </td>
                      <td className="text-right">
                        <div className="table-actions">
                          {Boolean(u.lpo_id) && (
                            <>
                              <button
                                className={`btn-login-lpo ${isCurrentlyImpersonated ? 'active' : ''}`}
                                onClick={() => handleLoginAsUserLpo(u, '/dashboard')}
                                disabled={loggingInUid === u.uid}
                                title={`Login as ${u.lpoName || u.email} to manage and create jobs`}
                              >
                                <LogIn size={14} />
                                <span>
                                  {loggingInUid === u.uid
                                    ? 'Switching...'
                                    : isCurrentlyImpersonated
                                      ? 'Manage LPO Jobs'
                                      : 'Login as LPO'}
                                </span>
                              </button>
                              <button
                                className="btn-create-job-lpo"
                                onClick={() => handleLoginAsUserLpo(u, '/new-job')}
                                disabled={loggingInUid === u.uid}
                                title={`Login as ${u.lpoName || u.email} and create a job`}
                              >
                                <PlusCircle size={14} />
                                <span>Create Job</span>
                              </button>
                            </>
                          )}
                          {isSuperAdmin && (
                            <>
                              <button 
                                className="btn-icon-warning" 
                                onClick={() => {
                                  setEditTarget(u);
                                  setEditEmail(u.email);
                                  setIsEditModalOpen(true);
                                }}
                                title="Edit User Email"
                              >
                                <Edit2 size={18} />
                              </button>
                              <button 
                                className="btn-icon-warning" 
                                onClick={() => {
                                  setResetTarget(u);
                                  setIsResetModalOpen(true);
                                }}
                                title="Reset Password"
                              >
                                <Key size={18} />
                              </button>
                            </>
                          )}
                          <button 
                            className="btn-icon-danger" 
                            onClick={() => handleDeleteUser(u.uid, u.email)}
                            title="Remove Access"
                          >
                            <Trash2 size={18} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filteredUsers.length === 0 && (
                  <tr>
                    <td colSpan={4} className="empty-row">
                      No users found matching your search.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="users-table-container glass-card">
            <table className="users-table">
              <thead>
                <tr>
                  <th>LPO Facility</th>
                  <th>Location</th>
                  <th>Assigned Operators</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredLpos.map((l) => {
                  const assignedUsers = users.filter(u => u.lpo_id === l.id);
                  const isCurrentlyImpersonated = impersonatedSession?.lpo_id === l.id;
                  const locationStr = [l.address || l.address1, l.suburb || l.city, l.state, l.postcode || l.zip]
                    .filter(Boolean)
                    .join(', ');

                  return (
                    <tr key={l.id} className={isCurrentlyImpersonated ? 'impersonated-row' : ''}>
                      <td>
                        <div className="user-cell">
                          <div className="user-avatar lpo-facility-avatar">
                            <Building2 size={18} />
                          </div>
                          <div className="user-info">
                            <span className="user-email">{l.name}</span>
                            <span className="user-id">LPO ID: {l.id}</span>
                          </div>
                        </div>
                      </td>
                      <td>
                        <div className="lpo-location-cell">
                          {locationStr ? (
                            <>
                              <MapPin size={14} />
                              <span>{locationStr}</span>
                            </>
                          ) : (
                            <span className="global-access">No address specified</span>
                          )}
                        </div>
                      </td>
                      <td>
                        <div className="assigned-operators-cell">
                          {assignedUsers.length > 0 ? (
                            assignedUsers.map(u => (
                              <span key={u.uid} className="operator-pill" title={u.email}>
                                <Users size={11} />
                                <span>{u.email}</span>
                              </span>
                            ))
                          ) : (
                            <span className="unassigned-text">No operators assigned</span>
                          )}
                        </div>
                      </td>
                      <td className="text-right">
                        <div className="table-actions">
                          <button
                            className={`btn-login-lpo ${isCurrentlyImpersonated ? 'active' : ''}`}
                            onClick={() => handleQuickLoginByLpoId(l.id, '/dashboard')}
                            disabled={loggingInUid === l.id}
                            title={`Login as ${l.name} to manage and create jobs`}
                          >
                            <LogIn size={14} />
                            <span>
                              {isCurrentlyImpersonated ? 'Manage LPO Jobs' : 'Login as LPO'}
                            </span>
                          </button>
                          <button
                            className="btn-create-job-lpo"
                            onClick={() => handleQuickLoginByLpoId(l.id, '/new-job')}
                            disabled={loggingInUid === l.id}
                            title={`Login as ${l.name} and create a job`}
                          >
                            <PlusCircle size={14} />
                            <span>Create Job</span>
                          </button>
                          {isPrivileged && (
                            <button
                              className="btn-icon-danger"
                              onClick={() => {
                                setDeletingLpo(l);
                                setIsDeleteLpoModalOpen(true);
                              }}
                              title="Permanently Delete LPO from Database"
                            >
                              <Trash2 size={18} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filteredLpos.length === 0 && (
                  <tr>
                    <td colSpan={4} className="empty-row">
                      No LPO facilities found matching your search.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create User Modal */}
      <div className={`modal-overlay ${isModalOpen ? 'active' : ''}`}>
        <div className="modal-content glass fade-in">
          <div className="modal-header">
            <div className="header-title">
              <UserPlus size={20} />
              <h2>Create New User</h2>
            </div>
            <button className="close-btn" onClick={() => setIsModalOpen(false)}>
              <X size={20} />
            </button>
          </div>

          <form onSubmit={handleCreateUser} className="create-user-form">
            <div className="form-section">
              <label className="m-label">Email Address</label>
              <div className="input-wrapper-glass">
                <Mail size={18} />
                <input 
                  type="email" 
                  placeholder="name@mailplus.com.au" 
                  value={newUser.email}
                  onChange={(e) => setNewUser({...newUser, email: e.target.value})}
                  required
                />
              </div>
            </div>

            <div className="form-section">
              <label className="m-label">Initial Password</label>
              <div className="input-wrapper-glass">
                <Lock size={18} />
                <input 
                  type="password" 
                  placeholder="Set account password" 
                  value={newUser.password}
                  onChange={(e) => setNewUser({...newUser, password: e.target.value})}
                  required
                  minLength={6}
                />
              </div>
            </div>

            <div className="form-section">
              <label className="m-label">System Role</label>
              <div className="role-selector">
                <button 
                  type="button"
                  className={`role-btn ${newUser.role === 'operator' ? 'active' : ''}`}
                  onClick={() => setNewUser({...newUser, role: 'operator'})}
                >
                  <Users size={18} />
                  <span>LPO Operator</span>
                </button>
                <button 
                  type="button"
                  className={`role-btn ${newUser.role === 'admin' ? 'active' : ''}`}
                  onClick={() => setNewUser({...newUser, role: 'admin'})}
                >
                  <Shield size={18} />
                  <span>Head Office Admin</span>
                </button>
              </div>
            </div>

            {(newUser.role === 'operator') && (
              <div className="form-section fade-in">
                <label className="m-label">Assign to LPO</label>
                <div className="input-wrapper-glass">
                  <Building2 size={18} />
                  <select 
                    value={newUser.lpo_id}
                    onChange={(e) => setNewUser({...newUser, lpo_id: e.target.value})}
                    required={newUser.role === 'operator'}
                  >
                    <option value="">Select an LPO Account</option>
                    {allLpos.map(l => (
                      <option key={l.id} value={l.id}>{l.name || l.id}</option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            <div className="modal-actions">
              <button 
                type="button" 
                className="btn-secondary-glass" 
                onClick={() => setIsModalOpen(false)}
                disabled={isSubmitting}
              >
                Cancel
              </button>
              <button 
                type="submit" 
                className="btn-primary-glass"
                disabled={isSubmitting}
              >
                {isSubmitting ? 'Creating...' : 'Confirm & Create'}
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* Reset Password Modal */}
      <div className={`modal-overlay ${isResetModalOpen ? 'active' : ''}`}>
        <div className="modal-content glass fade-in">
          <div className="modal-header">
            <div className="header-title">
              <Key size={20} />
              <h2>Reset Password</h2>
            </div>
            <button className="close-btn" onClick={() => {
              setIsResetModalOpen(false);
              setResetTarget(null);
            }}>
              <X size={20} />
            </button>
          </div>

          <p className="modal-info-text">
            Setting a new password for <strong>{resetTarget?.email}</strong>. 
            The user will need to use this new password for their next sign in.
          </p>

          <form onSubmit={handleResetPassword} className="create-user-form">
            <div className="form-section">
              <label className="m-label">New Password</label>
              <div className="input-wrapper-glass">
                <Lock size={18} />
                <input 
                  type="password" 
                  placeholder="Enter new password" 
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  required
                  minLength={6}
                  autoFocus
                />
              </div>
            </div>

            <div className="modal-actions">
              <button 
                type="button" 
                className="btn-secondary-glass" 
                onClick={() => {
                  setIsResetModalOpen(false);
                  setResetTarget(null);
                }}
                disabled={isSubmitting}
              >
                Cancel
              </button>
              <button 
                type="submit" 
                className="btn-primary-glass"
                disabled={isSubmitting}
              >
                {isSubmitting ? 'Resetting...' : 'Update Password'}
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* Edit User Modal */}
      <div className={`modal-overlay ${isEditModalOpen ? 'active' : ''}`}>
        <div className="modal-content glass fade-in">
          <div className="modal-header">
            <div className="header-title">
              <Edit2 size={20} />
              <h2>Edit User Details</h2>
            </div>
            <button className="close-btn" onClick={() => {
              setIsEditModalOpen(false);
              setEditTarget(null);
            }}>
              <X size={20} />
            </button>
          </div>

          <p className="modal-info-text">
            Update account details for user <strong>{editTarget?.uid.substring(0, 8)}</strong>.
          </p>

          <form onSubmit={handleUpdateUser} className="create-user-form">
            <div className="form-section">
              <label className="m-label">Email Address</label>
              <div className="input-wrapper-glass">
                <Mail size={18} />
                <input 
                  type="email" 
                  placeholder="name@mailplus.com.au" 
                  value={editEmail}
                  onChange={(e) => setEditEmail(e.target.value)}
                  required
                />
              </div>
            </div>

            <div className="modal-actions">
              <button 
                type="button" 
                className="btn-secondary-glass" 
                onClick={() => {
                  setIsEditModalOpen(false);
                  setEditTarget(null);
                }}
                disabled={isSubmitting}
              >
                Cancel
              </button>
              <button 
                type="submit" 
                className="btn-primary-glass"
                disabled={isSubmitting}
              >
                {isSubmitting ? 'Updating...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* Login as Any LPO Modal */}
      <div className={`modal-overlay ${isLoginAsModalOpen ? 'active' : ''}`}>
        <div className="modal-content glass fade-in">
          <div className="modal-header">
            <div className="header-title">
              <LogIn size={20} />
              <h2>Login as LPO</h2>
            </div>
            <button className="close-btn" onClick={() => setIsLoginAsModalOpen(false)}>
              <X size={20} />
            </button>
          </div>

          <p className="modal-info-text">
            Select any LPO account to view their portal, create jobs on their behalf, and manage their jobs and requests.
          </p>

          <div className="create-user-form">
            <div className="form-section">
              <label className="m-label">Filter LPOs</label>
              <div className="input-wrapper-glass">
                <Search size={18} />
                <input
                  type="text"
                  placeholder="Search LPO by name or suburb..."
                  value={lpoSearchTerm}
                  onChange={(e) => setLpoSearchTerm(e.target.value)}
                />
              </div>
            </div>

            <div className="form-section">
              <label className="m-label">Select LPO Facility</label>
              <div className="lpo-picker-list">
                {allLpos
                  .filter(l =>
                    l.name.toLowerCase().includes(lpoSearchTerm.toLowerCase()) ||
                    l.id.toLowerCase().includes(lpoSearchTerm.toLowerCase())
                  )
                  .map(l => {
                    const linkedUser = users.find(u => u.lpo_id === l.id);
                    const isSelected = selectedQuickLpoId === l.id;
                    return (
                      <div
                        key={l.id}
                        className={`lpo-picker-item ${isSelected ? 'selected' : ''}`}
                        onClick={() => setSelectedQuickLpoId(l.id)}
                      >
                        <div className="lpo-picker-main">
                          <Building2 size={16} />
                          <div>
                            <div className="lpo-picker-name">{l.name || l.id}</div>
                            <div className="lpo-picker-sub">
                              {linkedUser ? linkedUser.email : `LPO ID: ${l.id}`}
                            </div>
                          </div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          {isPrivileged && (
                            <button
                              type="button"
                              className="btn-picker-delete"
                              title="Delete LPO from database"
                              onClick={(e) => {
                                e.stopPropagation();
                                setDeletingLpo(l);
                                setIsDeleteLpoModalOpen(true);
                              }}
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                          {isSelected && <CheckCircle2 size={16} className="lpo-picker-check" />}
                        </div>
                      </div>
                    );
                  })}
              </div>
            </div>

            <div className="modal-actions">
              <button
                type="button"
                className="btn-secondary-glass"
                onClick={() => setIsLoginAsModalOpen(false)}
                disabled={isSubmitting}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-secondary-glass btn-create-direct"
                onClick={() => handleQuickLoginByLpoId(selectedQuickLpoId, '/new-job')}
                disabled={isSubmitting || !selectedQuickLpoId}
              >
                <PlusCircle size={15} />
                <span>Create Job</span>
              </button>
              <button
                type="button"
                className="btn-primary-glass"
                onClick={() => handleQuickLoginByLpoId(selectedQuickLpoId, '/dashboard')}
                disabled={isSubmitting || !selectedQuickLpoId}
              >
                {isSubmitting ? 'Switching...' : 'Login & Manage Jobs'}
              </button>
            </div>
          </div>
        </div>
      </div>

      <DeleteLpoModal
        isOpen={isDeleteLpoModalOpen}
        onClose={() => {
          setIsDeleteLpoModalOpen(false);
          setDeletingLpo(null);
        }}
        lpo={deletingLpo}
        onDeleted={() => {
          fetchUsers();
        }}
      />

      <style>{`
        .user-mgmt-premium { min-height: 100vh; background: var(--offwhite); position: relative; overflow-x: hidden; }
        .mesh-bg { position: fixed; top: 0; left: 0; right: 0; bottom: 0; z-index: 0; filter: blur(100px); opacity: 0.5; }
        .blob { position: absolute; border-radius: 50%; width: 600px; height: 600px; background: var(--cream-warm); }
        .blob-1 { top: -100px; right: -100px; }
        .blob-2 { bottom: -100px; left: -100px; background: var(--cream-warm); }

        .content-container { position: relative; z-index: 1; max-width: 1200px; margin: 0 auto; padding: 40px 24px 100px; }

        .page-header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 40px; }
        .title-area { display: flex; gap: 20px; align-items: center; }
        .header-icon { width: 44px; height: 44px; color: var(--ink); }
        .page-header h1 { font-family: var(--font-headings); font-size: 2.2rem; font-weight: 400; color: var(--ink); margin: 0; letter-spacing: -0.025em; }
        .page-header p { margin: 4px 0 0; color: var(--ink-soft); font-size: 1rem; font-weight: 400; }

        .header-actions-group { display: flex; align-items: center; gap: 12px; }

        .btn-secondary-action {
          background: white; color: var(--ink); border: 1.5px solid rgba(26, 61, 51, 0.2); padding: 13px 22px; border-radius: 18px;
          font-weight: 800; display: flex; align-items: center; gap: 10px; cursor: pointer;
          transition: all 0.25s;
        }
        .btn-secondary-action:hover { border-color: var(--ink); background: var(--cream-warm); transform: translateY(-2px); }

        .btn-premium-action {
          background: var(--ink); color: white; border: none; padding: 14px 28px; border-radius: 18px;
          font-weight: 800; display: flex; align-items: center; gap: 12px; cursor: pointer;
          box-shadow: 0 10px 25px rgba(26, 61, 51, 0.2); transition: all 0.3s;
        }
        .btn-premium-action:hover { transform: translateY(-4px); box-shadow: 0 15px 35px rgba(26, 61, 51, 0.25); }

        .active-impersonation-card {
          display: flex; align-items: center; justify-content: space-between; gap: 16px;
          padding: 16px 22px; margin-bottom: 24px;
          border: 1.5px solid rgba(168, 118, 58, 0.35);
          background: linear-gradient(135deg, rgba(255, 250, 240, 0.95), rgba(255, 255, 255, 0.9));
        }
        .imp-info { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; }
        .imp-badge {
          display: inline-flex; align-items: center; gap: 6px;
          background: var(--gold); color: white; padding: 5px 10px; border-radius: 8px;
          font-size: 0.68rem; font-weight: 800; letter-spacing: 0.05em;
        }
        .imp-details { display: flex; align-items: center; gap: 8px; font-size: 0.95rem; color: var(--ink); }
        .imp-details span { color: var(--ink-soft); font-size: 0.85rem; }
        .imp-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
        .btn-imp-primary, .btn-imp-secondary, .btn-imp-exit {
          display: inline-flex; align-items: center; gap: 6px; padding: 9px 14px; border-radius: 10px;
          font-size: 0.78rem; font-weight: 800; cursor: pointer; transition: all 0.2s; border: none;
        }
        .btn-imp-primary { background: var(--ink); color: white; }
        .btn-imp-primary:hover { opacity: 0.9; transform: translateY(-1px); }
        .btn-imp-secondary { background: white; color: var(--ink); border: 1px solid rgba(26, 61, 51, 0.2); }
        .btn-imp-secondary:hover { background: var(--offwhite); }
        .btn-imp-exit { background: #fee2e2; color: #b91c1c; }
        .btn-imp-exit:hover { background: #fecaca; }

        .filter-bar { margin-bottom: 24px; padding: 12px; }
        .search-pill { display: flex; align-items: center; gap: 12px; background: white; padding: 0 20px; border-radius: 14px; max-width: 400px; }
        .search-pill input { border: none; background: transparent; padding: 14px 0; width: 100%; font-weight: 500; outline: none; }

        .users-table-container { padding: 0; overflow: hidden; }
        .users-table { width: 100%; border-collapse: collapse; }
        .users-table th { text-align: left; padding: 20px 24px; font-family: var(--font-ui); font-size: 0.65rem; font-weight: 700; color: var(--ink-soft); text-transform: uppercase; letter-spacing: 0.1em; border-bottom: 1px solid rgba(0,0,0,0.05); }
        .users-table td { padding: 20px 24px; border-bottom: 1px solid rgba(0,0,0,0.03); }
        .users-table tr.impersonated-row { background: rgba(168, 118, 58, 0.06); }
        .text-right { text-align: right !important; }

        .user-cell { display: flex; align-items: center; gap: 16px; }
        .user-avatar { width: 40px; height: 40px; border-radius: 12px; display: flex; align-items: center; justify-content: center; font-weight: 800; color: white; background: var(--ink-soft); }
        .user-avatar.superadmin { background: #1a1a1a; box-shadow: 0 0 15px rgba(0,0,0,0.2); }
        .user-avatar.admin { background: var(--ink); }
        .user-avatar.operator { background: var(--gold); }
        
        .user-info { display: flex; flex-direction: column; }
        .user-email { font-weight: 700; color: var(--ink); font-size: 0.95rem; }
        .user-id { font-size: 0.7rem; color: var(--ink-soft); opacity: 0.6; }

        .role-tag { display: inline-flex; align-items: center; gap: 8px; padding: 6px 12px; border-radius: 8px; font-size: 0.7rem; font-weight: 800; }
        .role-tag.superadmin { background: #000; color: #fff; }
        .role-tag.admin { background: #e8f0fe; color: #1a73e8; }
        .role-tag.operator { background: #fff4e5; color: #d97706; }

        .lpo-cell { display: flex; align-items: center; gap: 8px; color: var(--ink-soft); font-weight: 600; font-size: 0.9rem; }
        .global-access { font-style: italic; color: var(--ink-soft); opacity: 0.5; }

        .table-actions { display: inline-flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }

        .btn-login-lpo {
          display: inline-flex; align-items: center; gap: 6px;
          padding: 8px 13px; border-radius: 10px;
          background: var(--ink); color: white; border: none;
          font-size: 0.75rem; font-weight: 800; cursor: pointer;
          transition: all 0.2s;
        }
        .btn-login-lpo:hover { background: #265446; transform: translateY(-1px); box-shadow: 0 4px 12px rgba(26, 61, 51, 0.2); }
        .btn-login-lpo.active { background: var(--gold); color: white; }

        .btn-create-job-lpo {
          display: inline-flex; align-items: center; gap: 5px;
          padding: 8px 12px; border-radius: 10px;
          background: rgba(26, 61, 51, 0.08); color: var(--ink);
          border: 1px solid rgba(26, 61, 51, 0.15);
          font-size: 0.75rem; font-weight: 800; cursor: pointer;
          transition: all 0.2s;
        }
        .btn-create-job-lpo:hover { background: rgba(26, 61, 51, 0.15); transform: translateY(-1px); }

        .btn-icon-danger { background: transparent; border: none; color: var(--danger); opacity: 0.5; cursor: pointer; transition: all 0.2s; padding: 8px; border-radius: 8px; }
        .btn-icon-danger:hover { opacity: 1; background: #fff5f5; }

        .btn-icon-warning { background: transparent; border: none; color: var(--gold); opacity: 0.5; cursor: pointer; transition: all 0.2s; padding: 8px; border-radius: 8px; }
        .btn-icon-warning:hover { opacity: 1; background: #fffdf5; }

        .empty-row { text-align: center; padding: 60px !important; color: var(--ink-soft); font-style: italic; }

        .modal-info-text { font-size: 0.9rem; color: var(--ink-soft); margin-bottom: 24px; line-height: 1.5; }

        /* Modal Redesign */
        .modal-overlay { position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(26, 61, 51, 0.4); backdrop-filter: blur(8px); display: none; align-items: center; justify-content: center; z-index: 2000; padding: 24px; }
        .modal-overlay.active { display: flex; }
        .modal-content { width: 100%; max-width: 520px; padding: 32px; border-radius: 24px; background: rgba(255, 255, 255, 0.95); backdrop-filter: blur(15px); }
        .modal-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 24px; }
        .header-title { display: flex; align-items: center; gap: 12px; }
        .header-title h2 { font-size: 1.25rem; font-weight: 800; margin: 0; }
        .close-btn { background: transparent; border: none; color: var(--ink-soft); cursor: pointer; }

        .create-user-form { display: flex; flex-direction: column; gap: 20px; }
        .form-section { display: flex; flex-direction: column; gap: 8px; }
        .m-label { font-size: 0.7rem; font-weight: 800; text-transform: uppercase; color: var(--ink-soft); letter-spacing: 0.5px; }
        
        .input-wrapper-glass { position: relative; display: flex; align-items: center; }
        .input-wrapper-glass svg { position: absolute; left: 16px; color: var(--ink-soft); opacity: 0.5; }
        .input-wrapper-glass input, .input-wrapper-glass select { width: 100%; padding: 14px 14px 14px 48px; border-radius: 14px; border: 1px solid rgba(0,0,0,0.05); background: white; font-weight: 600; outline: none; }
        
        .lpo-picker-list {
          max-height: 260px; overflow-y: auto; background: white;
          border-radius: 14px; border: 1px solid rgba(0,0,0,0.06); padding: 6px;
          display: flex; flex-direction: column; gap: 4px;
        }
        .lpo-picker-item {
          display: flex; align-items: center; justify-content: space-between;
          padding: 10px 12px; border-radius: 10px; cursor: pointer; transition: all 0.15s;
          border: 1px solid transparent;
        }
        .lpo-picker-item:hover { background: var(--offwhite); }
        .lpo-picker-item.selected { background: rgba(26, 61, 51, 0.08); border-color: var(--ink); }
        .lpo-picker-main { display: flex; align-items: center; gap: 10px; color: var(--ink); }
        .lpo-picker-name { font-weight: 700; font-size: 0.9rem; color: var(--ink); }
        .lpo-picker-sub { font-size: 0.75rem; color: var(--ink-soft); opacity: 0.75; }
        .lpo-picker-check { color: var(--ink); }

        .role-selector { display: flex; gap: 12px; }
        .role-btn { flex: 1; display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 16px; border-radius: 16px; border: 1px solid rgba(0,0,0,0.05); background: white; cursor: pointer; transition: all 0.2s; }
        .role-btn span { font-size: 0.8rem; font-weight: 800; }
        .role-btn.active { border-color: var(--ink); background: var(--offwhite); color: var(--ink); }
        .role-btn.active svg { color: var(--ink); }

        .modal-actions { display: flex; gap: 10px; margin-top: 8px; }
        .btn-secondary-glass { flex: 1; padding: 13px; border-radius: 14px; border: 1px solid rgba(0,0,0,0.08); background: white; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
        .btn-secondary-glass:disabled { opacity: 0.5; cursor: not-allowed; }
        .btn-create-direct { color: var(--ink); border-color: rgba(26, 61, 51, 0.25); }
        .btn-primary-glass { flex: 1.2; padding: 13px; border-radius: 14px; border: none; background: var(--ink); color: white; font-weight: 700; cursor: pointer; }
        .btn-primary-glass:disabled { opacity: 0.5; cursor: not-allowed; }

        .fade-in { animation: fadeIn 0.3s ease-out; }
        @keyframes fadeIn { from { opacity: 0; transform: translateY(5px); } to { opacity: 1; transform: translateY(0); } }

        @media (max-width: 768px) {
          .users-table th:nth-child(3), .users-table td:nth-child(3) { display: none; }
          .page-header { flex-direction: column; gap: 20px; }
          .header-right { width: 100%; flex-direction: column; }
          .btn-premium-action, .btn-secondary-action { width: 100%; justify-content: center; }
          .active-impersonation-card { flex-direction: column; align-items: flex-start; }
        }

        .admin-tabs-container {
          display: flex;
          gap: 12px;
          margin-bottom: 20px;
        }
        .admin-tab-btn {
          display: inline-flex;
          align-items: center;
          gap: 10px;
          padding: 12px 20px;
          border-radius: 14px;
          border: 1px solid rgba(255, 255, 255, 0.4);
          background: rgba(255, 255, 255, 0.6);
          backdrop-filter: blur(10px);
          color: var(--ink-soft);
          font-weight: 700;
          font-size: 0.9rem;
          cursor: pointer;
          transition: all 0.2s;
        }
        .admin-tab-btn:hover {
          background: rgba(255, 255, 255, 0.9);
          color: var(--ink);
          transform: translateY(-1px);
        }
        .admin-tab-btn.active {
          background: var(--ink);
          color: white;
          border-color: var(--ink);
          box-shadow: 0 4px 14px rgba(26, 61, 51, 0.15);
        }
        .admin-tab-btn.active .tab-count-pill {
          background: rgba(255, 255, 255, 0.2);
          color: white;
        }
        .tab-count-pill {
          font-size: 0.75rem;
          font-weight: 800;
          background: rgba(26, 61, 51, 0.08);
          color: var(--ink);
          padding: 2px 8px;
          border-radius: 10px;
        }
        .user-avatar.lpo-facility-avatar {
          background: #1a3d33;
        }
        .lpo-location-cell {
          display: flex;
          align-items: center;
          gap: 6px;
          color: var(--ink);
          font-size: 0.85rem;
          font-weight: 600;
        }
        .lpo-location-cell svg {
          color: var(--ink-soft);
          flex-shrink: 0;
        }
        .assigned-operators-cell {
          display: flex;
          flex-wrap: wrap;
          gap: 6px;
          align-items: center;
        }
        .operator-pill {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          background: rgba(26, 61, 51, 0.06);
          color: var(--ink);
          padding: 3px 8px;
          border-radius: 6px;
          font-size: 0.75rem;
          font-weight: 600;
        }
        .unassigned-text {
          font-style: italic;
          font-size: 0.8rem;
          color: var(--ink-soft);
          opacity: 0.6;
        }
        .btn-picker-delete {
          background: transparent;
          border: none;
          color: #dc2626;
          opacity: 0.5;
          cursor: pointer;
          padding: 4px 6px;
          border-radius: 6px;
          transition: all 0.2s;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .btn-picker-delete:hover {
          opacity: 1;
          background: #fee2e2;
        }
      `}</style>
    </div>
  );
};

export default UserManagement;
