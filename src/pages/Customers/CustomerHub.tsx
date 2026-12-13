import React, { useEffect, useState } from 'react';
import { 
  Users, 
  Search, 
  MapPin, 
  Phone, 
  Filter,
  Plus,
  Mail,
  CreditCard,
  Rocket,
  User,
  Building2,
  Edit2,
  UserMinus,
  StickyNote,
  Trash2
} from 'lucide-react';
import LoadingScreen from '../../components/LoadingScreen';
import EditCustomerModal from '../../components/EditCustomerModal';
import CancelCustomerModal from '../../components/CancelCustomerModal';
import CustomerNotesModal from '../../components/CustomerNotesModal';
import DeleteCustomerModal from '../../components/DeleteCustomerModal';
import { collection, query, getDocs, orderBy, where } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { useLpo } from '../../context/LpoContext';
import CustomSelect from '../../components/CustomSelect';

const CustomerHub: React.FC = () => {
  const { lpo, isAdmin, isRealAdmin, isSuperAdmin, allLpos, selectedLpoIds, setSelectedLpoIds } = useLpo();
  const isPrivileged = isAdmin || isRealAdmin || isSuperAdmin;
  const [customers, setCustomers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [serviceFilter, setServiceFilter] = useState<string[]>(['all']);
  const [billingFilter, setBillingFilter] = useState<string[]>(['all']);
  const [jobTypeFilter, setJobTypeFilter] = useState<string[]>(['all']);
  const [statusFilter, setStatusFilter] = useState<string[]>(['active']);
  const [editingCustomer, setEditingCustomer] = useState<any | null>(null);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [cancellingCustomer, setCancellingCustomer] = useState<any | null>(null);
  const [isCancelModalOpen, setIsCancelModalOpen] = useState(false);
  const [notesCustomer, setNotesCustomer] = useState<any | null>(null);
  const [isNotesModalOpen, setIsNotesModalOpen] = useState(false);
  const [deletingCustomer, setDeletingCustomer] = useState<any | null>(null);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);

  useEffect(() => {
    const fetchCustomers = async () => {
      try {
        setLoading(true);
        let allCustomers: any[] = [];
        let allRequests: any[] = [];

        const isFilteredByLpo = !selectedLpoIds.includes('all') && selectedLpoIds.length > 0;
        let lposToFetch = isFilteredByLpo ? allLpos.filter(l => selectedLpoIds.includes(l.id)) : [...allLpos];

        if (lposToFetch.length === 0 && lpo) {
          lposToFetch.push(lpo);
        }

        // Fetch customers from all relevant LPOs
        await Promise.all(lposToFetch.map(async (targetLpo) => {
          const q = query(
            collection(db, `lpo/${targetLpo.id}/customers`),
            orderBy('companyName', 'asc')
          );
          const snapshot = await getDocs(q);
          const customersData = snapshot.docs.map(doc => ({ 
            ...doc.data(), 
            id: doc.id, 
            lpo_id: targetLpo.id,
            lpoName: targetLpo.name 
          }));
          allCustomers = [...allCustomers, ...customersData];
        }));

        // Fetch Requests to calculate stats
        let reqBaseQ = collection(db, 'requests');
        let reqConstraints: any[] = [];
        if (isFilteredByLpo) {
          if (selectedLpoIds.length === 1) {
            reqConstraints.push(where('lpo_id', '==', selectedLpoIds[0]));
          } else {
            reqConstraints.push(where('lpo_id', 'in', selectedLpoIds.slice(0, 30)));
          }
        }
        const requestsSnap = await getDocs(query(reqBaseQ, ...reqConstraints));
        allRequests = requestsSnap.docs.map(doc => doc.data());

        // Aggregate Stats
        const statsMap: Record<string, { totalJobs: number, lastJobDate: string | null }> = {};
        
        allRequests.forEach(req => {
          const custId = req.netsuiteCustomerId?.toString() || req.customer?.netsuiteId?.toString();
          const company = req.customer?.company;
          const key = custId || company;
          if (!key) return;

          if (!statsMap[key]) {
            statsMap[key] = { totalJobs: 0, lastJobDate: null };
          }
          statsMap[key].totalJobs += 1;
          if (req.date) {
            if (!statsMap[key].lastJobDate || req.date > statsMap[key].lastJobDate) {
              statsMap[key].lastJobDate = req.date;
            }
          }
        });

        // Merge stats
        const enrichedCustomers = allCustomers.map((c: any) => {
          const custId = (c.companyId || c.customerInternalId || '').toString();
          const company = c.companyName || c.company_name || '';
          const stats = (custId && statsMap[custId]) ? statsMap[custId] : (company ? statsMap[company] : null);
          
          return {
            ...c,
            totalJobs: stats?.totalJobs || 0,
            lastJobDate: stats?.lastJobDate || c.lastJobDate || null
          };
        });

        setCustomers(enrichedCustomers);
      } catch (error) {
        console.error("Error fetching customers/stats:", error);
      } finally {
        setLoading(false);
      }
    };

    if (lpo || isAdmin) {
      fetchCustomers();
    }
  }, [lpo, isAdmin, selectedLpoIds, allLpos]);

  const filteredCustomers = customers.filter(c => {
    // 1. Search Filter
    const searchStr = searchTerm.toLowerCase();
    const name = (c.companyName || c.company_name || '').toLowerCase();
    const city = (c.city || c.address?.suburb || '').toLowerCase();
    const franchisee = (c.franchiseeText || '').toLowerCase();
    const matchesSearch = name.includes(searchStr) || city.includes(searchStr) || franchisee.includes(searchStr);

    if (!matchesSearch) return false;

    // 2. Advanced Filters
    if (!serviceFilter.includes('all')) {
      const matchesService = 
        (serviceFilter.includes('lpo-to-site') && c.lpoServiceAMPOInternalID && c.lpoServiceAMPOInternalID !== 'null') ||
        (serviceFilter.includes('site-to-lpo') && c.lpoServicePMPOInternalID && c.lpoServicePMPOInternalID !== 'null') ||
        (serviceFilter.includes('round-trip') && c.lpoServiceAMPOPMPOInternalID && c.lpoServiceAMPOPMPOInternalID !== 'null');
      if (!matchesService) return false;
    }

    if (!billingFilter.includes('all')) {
      const b = (c.billing || '').toLowerCase();
      if (!billingFilter.includes(b)) return false;
    }

    if (!jobTypeFilter.includes('all')) {
      const jt = (c.jobtype || c.jobType || '').toLowerCase();
      const normalizedJt = jt === 'one-off' ? 'adhoc' : jt;
      if (!jobTypeFilter.includes(jt) && !jobTypeFilter.includes(normalizedJt)) return false;
    }

    if (!statusFilter.includes('all')) {
      const isCancelled = c.status === 'cancelled';
      const matchesActive = statusFilter.includes('active') && !isCancelled;
      const matchesCancelled = statusFilter.includes('cancelled') && isCancelled;
      if (!matchesActive && !matchesCancelled) return false;
    }

    return true;
  });

  return (
    <div className="customer-hub-premium">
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
                  <h1>Customer Hub <span className="title-count">{filteredCustomers.length}</span></h1>
                  <p>Manage and track your service territory clients.</p>
                </div>
              </div>
           </div>
           <div className="header-right">
              {isAdmin && (
                <CustomSelect 
                  value={selectedLpoIds}
                  onChange={(val) => setSelectedLpoIds(val)}
                  options={[
                    { value: 'all', label: 'All LPOs', icon: <MapPin size={14} /> },
                    ...allLpos.map(l => ({ value: l.id, label: l.name || l.id, icon: <MapPin size={14} /> }))
                  ]}
                  className="lpo-select-custom"
                  multiple={true}
                />
              )}
              <button 
                className="btn-premium-action" 
                onClick={() => {
                  const targetLpoParam = selectedLpoIds.length === 1 && selectedLpoIds[0] !== 'all' ? `?lpoId=${selectedLpoIds[0]}` : '';
                  window.location.href = `/new-job${targetLpoParam}`;
                }}
              >
                <Plus size={20} />
                <span>NEW JOB FOR CUSTOMER</span>
              </button>
           </div>
        </header>

        <div className="hub-controls">
           <div className="search-bar-glass">
              <Search size={20} />
              <input 
                type="text" 
                placeholder="Search by company, contact or suburb..." 
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
           </div>
           <div className="filter-group-glass">
              <CustomSelect 
                value={serviceFilter}
                onChange={(val) => setServiceFilter(val)}
                options={[
                  { value: 'all', label: 'All Service Types', icon: <Filter size={14} /> },
                  { value: 'lpo-to-site', label: 'LPO ➔ Site' },
                  { value: 'site-to-lpo', label: 'Site ➔ LPO' },
                  { value: 'round-trip', label: 'Round Trip' }
                ]}
                className="hub-filter-custom"
                multiple={true}
              />
              <CustomSelect 
                value={billingFilter}
                onChange={(val) => setBillingFilter(val)}
                options={[
                  { value: 'all', label: 'All Billing', icon: <CreditCard size={14} /> },
                  { value: 'customer', label: 'Customer' },
                  { value: 'lpo', label: 'LPO Paid' }
                ]}
                className="hub-filter-custom"
                multiple={true}
              />
              <CustomSelect 
                value={jobTypeFilter}
                onChange={(val) => setJobTypeFilter(val)}
                options={[
                  { value: 'all', label: 'All Job Types', icon: <Rocket size={14} /> },
                  { value: 'adhoc', label: 'Adhoc / One-off' },
                  { value: 'scheduled', label: 'Scheduled' }
                ]}
                className="hub-filter-custom"
                multiple={true}
              />
              <CustomSelect 
                value={statusFilter}
                onChange={(val) => setStatusFilter(val)}
                options={[
                  { value: 'all', label: 'All Accounts' },
                  { value: 'active', label: 'Active Accounts', icon: <Users size={14} /> },
                  { value: 'cancelled', label: 'Cancelled Only' }
                ]}
                className="hub-filter-custom"
                multiple={true}
              />
           </div>
        </div>

        <div className="customers-view">
           {loading ? (
             <LoadingScreen fullScreen={false} message="Syncing Database" />
           ) : filteredCustomers.length === 0 ? (
             <div className="empty-hub glass-card">
                <Users size={64} className="empty-icon" />
                <h3>No Customers Found</h3>
                <p>Start a job for a new client to see them listed here.</p>
             </div>
           ) : (
             <div className="customer-grid">
                {filteredCustomers.map((customer) => {
                    const targetLpo = allLpos.find(l => l.id === customer.lpo_id) || (customer.lpo_id === lpo?.id ? lpo : null);
                    let parsedTerritories: any[] = [];
                    if (targetLpo?.franchiseeTerritoryJSON) {
                      let rawTerritories: any[] = [];
                      if (Array.isArray(targetLpo.franchiseeTerritoryJSON)) {
                        rawTerritories = targetLpo.franchiseeTerritoryJSON;
                      } else {
                        try {
                          const parsed = JSON.parse(targetLpo.franchiseeTerritoryJSON);
                          rawTerritories = Array.isArray(parsed) ? parsed : [];
                        } catch (e) {
                          console.error("Failed to parse territory JSON:", e);
                        }
                      }
                      parsedTerritories = rawTerritories.map(item => {
                        if (typeof item === 'string') {
                          const parts = item.split(',');
                          const suburb = parts[0]?.trim() || '';
                          const rest = parts[1]?.trim() || '';
                          const restParts = rest.split(' ');
                          const state = restParts[0] || '';
                          const postcode = restParts[restParts.length - 1] || '';
                          return { suburb, state, postcode };
                        }
                        return {
                          suburb: item.suburb || '',
                          state: item.state || '',
                          postcode: item.postcode || ''
                        };
                      });
                    }

                    const custSuburb = (customer.city || customer.address?.suburb || '').trim().toUpperCase();
                    const custState = (customer.state || customer.address?.state || '').trim().toUpperCase();
                    const custPostcode = (customer.postcode || customer.zip || customer.address?.postcode || '').toString().trim();

                    const isAddressCovered = parsedTerritories.length > 0 ? parsedTerritories.some(t => {
                      return t.suburb.toUpperCase() === custSuburb && 
                             t.state.toUpperCase() === custState && 
                             t.postcode === custPostcode;
                    }) : true;

                    const isOutsideCoverage = targetLpo?.franchiseeTerritoryJSON ? !isAddressCovered : false;

                    return (
                      <div key={customer.id} className="customer-card glass-card">
                        <div className="card-header-premium">
                           <div className="header-top-row">
                              <div className={`status-badge-premium ${customer.status === 'Active' ? 'active' : customer.status === 'cancelled' ? 'cancelled' : 'awaiting'}`}>
                                 {customer.status === 'Active' ? 'ACTIVE' : customer.status === 'cancelled' ? 'CANCELLED' : 'AWAITING T&C'}
                              </div>
                              <div className="card-actions-group">
                                 <button 
                                   className="action-btn-pill" 
                                   onClick={() => {
                                     setEditingCustomer(customer);
                                     setIsEditModalOpen(true);
                                   }}
                                   title="Edit Customer Details"
                                 >
                                    <Edit2 size={14} />
                                 </button>
                                 <button 
                                   className="action-btn-pill" 
                                   onClick={() => {
                                     setNotesCustomer(customer);
                                     setIsNotesModalOpen(true);
                                   }}
                                   title="Customer Notes"
                                 >
                                    <StickyNote size={14} />
                                 </button>
                                 {customer.status !== 'cancelled' && (
                                   <button 
                                     className="action-btn-pill cancel" 
                                     onClick={() => {
                                       setCancellingCustomer(customer);
                                       setIsCancelModalOpen(true);
                                     }}
                                     title="Cancel Customer"
                                   >
                                      <UserMinus size={14} />
                                   </button>
                                 )}
                                 {isPrivileged && (
                                   <button 
                                     className="action-btn-pill delete" 
                                     onClick={() => {
                                       setDeletingCustomer(customer);
                                       setIsDeleteModalOpen(true);
                                     }}
                                     title="Delete Subcustomer from Database"
                                   >
                                      <Trash2 size={14} />
                                   </button>
                                 )}
                              </div>
                           </div>

                           <div className="header-main-row">
                              <div className="avatar">
                                 {(customer.companyName || customer.company_name || '?').charAt(0)}
                              </div>
                              <div className="main-info">
                                 <h3>{customer.companyName || customer.company_name}</h3>
                                 <div className="info-tags">
                                    {isAdmin && customer.lpoName && (
                                      <div className="sub-info lpo-tag">
                                         <Building2 size={12} />
                                         <span>LPO: {customer.lpoName}</span>
                                      </div>
                                    )}
                                    {customer.franchiseeText && (
                                      <div className="sub-info franchisee-tag">
                                         <Users size={12} />
                                         <span>{customer.franchiseeText}</span>
                                      </div>
                                    )}
                                 </div>
                              </div>
                           </div>
                        </div>

                        <div className="card-body">
                           <div className="contact-item">
                              <User size={14} />
                              <span>{customer.firstName || customer.first_name ? `${customer.firstName || customer.first_name} ${customer.lastName || customer.last_name || ''}` : customer.contact || 'No contact name'}</span>
                           </div>
                           <div className="contact-item">
                              <Mail size={14} />
                              <span>{customer.customerEmail || customer.email || 'No email'}</span>
                           </div>
                           <div className="contact-item">
                              <Phone size={14} />
                              <span>{customer.customerPhone || customer.phone || 'No phone'}</span>
                           </div>
                           <div className="contact-item" style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                <MapPin size={14} />
                                <span>{(customer.address1 || customer.address?.street || 'No address')}, {(customer.city || customer.address?.suburb || '')} {(customer.state || customer.address?.state || '')} {(customer.postcode || customer.zip || customer.address?.postcode || '')}</span>
                              </div>
                              {isOutsideCoverage && (
                                <div className="coverage-warning" style={{ color: '#dc2626', fontSize: '0.75rem', fontWeight: 'bold', display: 'flex', alignItems: 'center', gap: '4px', marginTop: '6px', padding: '4px 8px', background: 'rgba(220, 38, 38, 0.08)', borderRadius: '6px' }}>
                                  <MapPin size={12} />
                                  <span>Outside LPO coverage area</span>
                                </div>
                              )}
                           </div>
                       </div>
  
                        <div className="services-setup-premium">
                           <div className="setup-header">
                              <Rocket size={12} />
                              <span>SERVICES SETUP</span>
                           </div>
                           <div className="setup-tags">
                              <span className={`service-tag-pill ${customer.lpoServiceAMPOInternalID && customer.lpoServiceAMPOInternalID !== 'null' ? 'enabled' : 'disabled'}`}>
                                LPO ➔ Site
                              </span>
                              <span className={`service-tag-pill ${customer.lpoServicePMPOInternalID && customer.lpoServicePMPOInternalID !== 'null' ? 'enabled' : 'disabled'}`}>
                                Site ➔ LPO
                              </span>
                              <span className={`service-tag-pill ${customer.lpoServiceAMPOPMPOInternalID && customer.lpoServiceAMPOPMPOInternalID !== 'null' ? 'enabled' : 'disabled'}`}>
                                Round Trip
                              </span>
                           </div>
                        </div>

                       <div className="service-details-premium">
                          <div className="detail-tag">
                             <CreditCard size={12} />
                             <span>Billing: <strong style={{ textTransform: 'uppercase' }}>{customer.billing || 'N/A'}</strong></span>
                          </div>
                          <div className="detail-tag">
                             <Rocket size={12} />
                             <span>Job Type: <strong style={{ textTransform: 'capitalize' }}>{customer.jobtype || customer.jobType || 'N/A'}</strong></span>
                          </div>
                       </div>

                       <div className="card-footer">
                          <div className="stats">
                             <div className="stat-item">
                              <label>Total Jobs</label>
                              <span>{customer.totalJobs || 0}</span>
                           </div>
                           <div className="stat-item">
                              <label>Last Service</label>
                              <span>{customer.lastJobDate ? (customer.lastJobDate.includes('-') ? customer.lastJobDate.split('-').reverse().join('/') : new Date(customer.lastJobDate).toLocaleDateString()) : 'N/A'}</span>
                             </div>
                          </div>
                          <button 
                            className="view-details" 
                            onClick={() => window.location.href = `/new-job?rebook=true&customerId=${customer.id}&lpoId=${customer.lpo_id || ''}`} 
                            title={isOutsideCoverage ? "Outside LPO Coverage" : "Book New Job"}
                            disabled={isOutsideCoverage}
                            style={isOutsideCoverage ? { opacity: 0.5, cursor: 'not-allowed', background: 'rgba(0, 0, 0, 0.05)', color: 'rgba(0, 0, 0, 0.3)' } : undefined}
                          >
                             <Plus size={18} />
                          </button>
                       </div>
                    </div>
                 );
                 })}
              </div>
            )}
        </div>
      </div>

      <EditCustomerModal 
        isOpen={isEditModalOpen}
        onClose={() => setIsEditModalOpen(false)}
        customer={editingCustomer}
        onUpdate={(updatedCust) => {
          setCustomers(prev => prev.map(c => c.id === updatedCust.id ? updatedCust : c));
        }}
      />

      <CancelCustomerModal 
        isOpen={isCancelModalOpen}
        onClose={() => setIsCancelModalOpen(false)}
        customer={cancellingCustomer}
        onUpdate={(updatedCust) => {
          setCustomers(prev => prev.map(c => c.id === updatedCust.id ? updatedCust : c));
        }}
        onOpenDeleteModal={(cust) => {
          setDeletingCustomer(cust);
          setIsDeleteModalOpen(true);
        }}
      />

      <CustomerNotesModal 
        isOpen={isNotesModalOpen}
        onClose={() => setIsNotesModalOpen(false)}
        customer={notesCustomer}
      />

      <DeleteCustomerModal
        isOpen={isDeleteModalOpen}
        onClose={() => {
          setIsDeleteModalOpen(false);
          setDeletingCustomer(null);
        }}
        customer={deletingCustomer}
        onDeleted={(deletedId) => {
          setCustomers(prev => prev.filter(c => c.id !== deletedId));
        }}
      />

      <style>{`
        .customer-hub-premium { min-height: 100vh; background: var(--offwhite); padding: 40px 24px 100px; position: relative; overflow-x: hidden; }
        .mesh-bg { position: fixed; top: 0; left: 0; right: 0; bottom: 0; z-index: 0; filter: blur(100px); opacity: 0.5; }
        .blob { position: absolute; border-radius: 50%; width: 600px; height: 600px; background: var(--cream-warm); }
        .blob-1 { top: -100px; right: -100px; }
        .blob-2 { bottom: -100px; left: -100px; background: var(--cream-warm); }

        .lpo-select-custom {
          margin-right: 16px;
          min-width: 200px;
        }

        .lpo-tag { color: var(--gold); background: rgba(234, 240, 68, 0.1); padding: 2px 8px; border-radius: 6px; width: fit-content; margin-bottom: 4px; }

        .content-container { position: relative; z-index: 1; max-width: 1200px; margin: 0 auto; }

        .page-header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 40px; }
        .title-area { display: flex; gap: 20px; align-items: center; }
        .header-icon { width: 44px; height: 44px; color: var(--ink); }
        .page-header h1 { font-family: var(--font-headings); font-size: 2.2rem; font-weight: 400; color: var(--ink); margin: 0; letter-spacing: -0.025em; display: flex; align-items: center; gap: 12px; }
        .title-count { font-family: var(--font-ui); font-size: 1rem; background: var(--cream-warm); color: var(--ink); padding: 4px 12px; border-radius: 12px; font-weight: 700; opacity: 0.8; }
        .page-header p { margin: 4px 0; color: var(--ink-soft); font-size: 1rem; font-weight: 400; }

        .btn-premium-action {
          background: var(--ink); color: white; border: none; padding: 14px 28px; border-radius: 18px;
          font-weight: 800; display: flex; align-items: center; gap: 12px; cursor: pointer;
          box-shadow: 0 10px 25px rgba(26, 61, 51, 0.2); transition: all 0.3s;
        }

        .hub-controls { display: flex; justify-content: space-between; align-items: center; margin-bottom: 32px; gap: 20px; }
        .search-bar-glass {
           flex: 1; display: flex; align-items: center; gap: 16px; background: rgba(255,255,255,0.7);
           backdrop-filter: blur(10px); padding: 0 24px; border-radius: 20px; border: 1px solid rgba(255,255,255,0.4);
           max-width: 600px;
        }
        .search-bar-glass input { border: none; background: transparent; padding: 18px 0; width: 100%; font-weight: 600; font-size: 1rem; color: var(--ink); }
        .search-bar-glass input:focus { outline: none; }
        .search-bar-glass svg { color: var(--ink-soft); }

        .filter-group-glass { display: flex; gap: 8px; align-items: center; }
        .hub-filter-custom { min-width: 160px; }
        .hub-filter-custom .select-trigger {
          padding: 8px 14px;
          border-radius: 16px;
          font-size: 0.85rem;
          background: rgba(255, 255, 255, 0.7);
        }

        .customers-view { margin-top: 20px; }
        .glass-card { background: rgba(255, 255, 255, 0.7); backdrop-filter: blur(20px); border: 1px solid rgba(255, 255, 255, 0.4); border-radius: 32px; padding: 24px; }
        
        .customer-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(360px, 1fr)); gap: 32px; }
        .customer-card { transition: all 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275); display: flex; flex-direction: column; }
        .customer-card:hover { transform: translateY(-8px); background: var(--paper); box-shadow: 0 20px 40px rgba(26, 61, 51, 0.08); }

        .card-header-premium { display: flex; flex-direction: column; gap: 16px; margin-bottom: 20px; }
        .header-top-row { display: flex; justify-content: space-between; align-items: center; }
        .header-main-row { display: flex; align-items: flex-start; gap: 16px; }

        .avatar { width: 52px; height: 52px; background: var(--cream-warm); border-radius: 16px; display: flex; align-items: center; justify-content: center; font-weight: 400; color: var(--ink); font-size: 1.4rem; font-family: var(--font-headings); flex-shrink: 0; }
        .main-info { flex: 1; min-width: 0; }
        .main-info h3 { margin: 0; font-size: 1.25rem; font-weight: 400; color: var(--ink); letter-spacing: -0.015em; font-family: var(--font-headings); line-height: 1.2; margin-bottom: 6px; word-break: break-word; }
        .info-tags { display: flex; flex-wrap: wrap; gap: 8px; }
        .sub-info { display: flex; align-items: center; gap: 6px; color: var(--ink-soft); font-size: 0.7rem; font-weight: 500; text-transform: uppercase; letter-spacing: 0.05em; }
        .franchisee-tag { color: var(--ink); background: rgba(26, 61, 51, 0.05); padding: 4px 10px; border-radius: 8px; }
        .status-badge-premium { font-family: var(--font-ui); padding: 6px 12px; border-radius: 10px; font-size: 0.6rem; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; }
        .status-badge-premium.active { background: #ecfdf5; color: #059669; border: 1px solid #d1fae5; }
        .status-badge-premium.awaiting { background: #fffbeb; color: #d97706; border: 1px solid #fef3c7; }
        .status-badge-premium.cancelled { background: #fef2f2; color: #dc2626; border: 1px solid #fee2e2; }

        .card-actions-group { display: flex; align-items: center; gap: 6px; }
        .action-btn-pill {
          width: 32px; height: 32px; border-radius: 10px; background: white;
          border: 1px solid var(--cream-warm); color: var(--ink-soft); cursor: pointer; display: flex;
          align-items: center; justify-content: center; transition: all 0.2s;
        }
        .action-btn-pill:hover { background: var(--ink); color: white; border-color: var(--ink); }
        .action-btn-pill.cancel:hover { background: #dc2626; color: white; border-color: #dc2626; }
        .action-btn-pill.delete { color: #dc2626; }
        .action-btn-pill.delete:hover { background: #dc2626; color: white; border-color: #dc2626; }

        .card-body { border-top: 1px solid var(--cream-warm); border-bottom: 1px solid var(--cream-warm); padding: 16px 0; margin-bottom: 16px; display: flex; flex-direction: column; gap: 10px; }
        .contact-item { display: flex; align-items: center; gap: 10px; color: var(--ink-soft); font-size: 0.85rem; font-weight: 600; }
        .contact-item svg { color: var(--ink-soft); opacity: 0.6; }

        .service-details-premium { padding: 0 24px 16px; display: flex; gap: 12px; }
        .detail-tag { display: flex; align-items: center; gap: 6px; background: var(--paper); padding: 6px 12px; border-radius: 10px; font-size: 0.75rem; font-weight: 600; color: var(--ink-soft); }
        .detail-tag svg { color: var(--gold); }
        .detail-tag strong { color: var(--ink); }
 
        .services-setup-premium { padding: 0 24px 16px; }
        .setup-header { display: flex; align-items: center; gap: 6px; margin-bottom: 8px; }
        .setup-header span { font-family: var(--font-ui); font-size: 0.55rem; font-weight: 500; color: var(--ink-soft); opacity: 0.6; letter-spacing: 0.16em; text-transform: uppercase; }
        .setup-header svg { color: var(--gold); opacity: 0.6; }
        .setup-tags { display: flex; flex-wrap: wrap; gap: 8px; }
        .service-tag-pill { font-family: var(--font-ui); padding: 4px 10px; border-radius: 20px; font-size: 0.55rem; font-weight: 500; border: 1px solid transparent; text-transform: uppercase; letter-spacing: 0.05em; }
        .service-tag-pill.enabled { background: var(--cream-warm); color: var(--ink); border-color: rgba(26, 61, 51, 0.1); }
        .service-tag-pill.disabled { background: var(--offwhite); color: var(--ink-soft); border-color: var(--cream-warm); text-decoration: line-through; opacity: 0.6; }

        .card-footer { display: flex; justify-content: space-between; align-items: flex-end; }
        .stats { display: flex; gap: 20px; }
        .stat-item { display: flex; flex-direction: column; }
        .stat-item label { font-family: var(--font-ui); font-size: 0.55rem; font-weight: 500; color: var(--ink-soft); opacity: 0.6; text-transform: uppercase; margin-bottom: 2px; letter-spacing: 0.16em; }
        .stat-item span { font-family: var(--font-ui); font-size: 0.75rem; font-weight: 500; color: var(--ink); }

        .view-details { width: 40px; height: 40px; border-radius: 12px; background: var(--cream-warm); border: none; color: var(--ink); cursor: pointer; display: flex; align-items: center; justify-content: center; transition: all 0.2s; }
        .view-details:hover { background: var(--ink); color: white; }

        .empty-hub { text-align: center; padding: 80px; color: var(--ink-soft); }
        .empty-icon { opacity: 0.2; margin-bottom: 24px; }
        .empty-hub h3 { color: var(--ink); margin-bottom: 8px; }

        @media (max-width: 768px) {
           .customer-hub-premium { padding: 16px 12px 100px; }
           .page-header { flex-direction: column; gap: 16px; margin-bottom: 24px; }
           .page-header h1 { font-size: 1.5rem; }
           .page-header p { font-size: 0.85rem; }
           .header-icon { width: 32px; height: 32px; }
           .header-right { width: 100%; }
           .btn-premium-action { width: 100%; justify-content: center; padding: 12px 20px; font-size: 0.85rem; }
           
           .hub-controls { flex-direction: column; align-items: stretch; gap: 12px; margin-bottom: 24px; }
           .search-bar-glass { max-width: none; padding: 0 12px; }
           .search-bar-glass input { padding: 14px 0; font-size: 0.9rem; }
           .filter-group-glass { flex-direction: column; gap: 8px; width: 100%; }
           .hub-filter-custom { width: 100%; }
           .hub-filter-custom .select-trigger { padding: 12px; }

           .customer-grid { gap: 16px; grid-template-columns: 1fr; }
           .customer-card { padding: 16px; border-radius: 24px; }
           .card-header-premium { gap: 12px; margin-bottom: 16px; }
           .avatar { width: 44px; height: 44px; font-size: 1.2rem; border-radius: 12px; }
           .main-info h3 { font-size: 1.1rem; }
           .status-badge-premium { font-size: 0.55rem; padding: 4px 10px; }
           .action-btn-pill { width: 30px; height: 30px; }

           .card-body { padding: 12px 0; margin-bottom: 12px; gap: 8px; }
           .contact-item { font-size: 0.75rem; }
           
           .service-details-premium, .services-setup-premium { padding: 0 0 12px; }
           .detail-tag { padding: 4px 8px; font-size: 0.7rem; }
           .service-tag-pill { padding: 3px 8px; font-size: 0.5rem; }
           
           .card-footer { padding-top: 12px; border-top: 1px solid var(--cream-warm); }
           .stat-item label { font-size: 0.5rem; }
           .stat-item span { font-size: 0.7rem; }
           .view-details { width: 32px; height: 32px; border-radius: 10px; }
        }
      `}</style>
    </div>
  );
};

export default CustomerHub;
