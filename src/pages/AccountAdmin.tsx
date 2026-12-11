import React, { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CreditCard, Wallet, TrendingUp, AlertTriangle, Users, BookOpen, Clock, LogOut, GraduationCap, ArrowDownRight, ArrowUpRight } from 'lucide-react';
import { db } from '../firebase';
import { collection, query, where, onSnapshot, doc, limit } from 'firebase/firestore';
import { formatBSDate, formatBSDateYMD } from '../lib/nepaliDate';
import { useAuth } from '../contexts/AuthContext';
import { useUnsavedWorkContext } from '../contexts/UnsavedWorkContext';

import SimpleStudentLedgerTab from '../components/fee_management/SimpleStudentLedgerTab';
import FeeStructure from './FeeStructure';
import ReportsAnalyticsTab from '../components/fee_management/ReportsAnalyticsTab';
import StudentLedgerDetailTab from '../components/fee_management/StudentLedgerDetailTab';
import RemitBillsGeneratorTab from '../components/fee_management/RemitBillsGeneratorTab';
import TransactionHistoryTab from '../components/fee_management/TransactionHistoryTab';
import LedgerAuditLogTab from '../components/fee_management/LedgerAuditLogTab';
import FamilyConsolidatedBillingTab from '../components/fee_management/FamilyConsolidatedBillingTab';
import FeeControlCenterTab from '../components/fee_management/FeeControlCenterTab';

export default function AccountAdmin() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { confirmLeaveIfDirty } = useUnsavedWorkContext();
  const [activeTab, setActiveTab] = useState(() => {
    return searchParams.get('tab') || 'fee_structure';
  });
  const [ledgerFilterStatus, setLedgerFilterStatus] = useState('All');
  const [historySearchTerm, setHistorySearchTerm] = useState('');
  const { user, userRole, isAuthenticated, loading: authLoading } = useAuth();
  const [targetStudentId, setTargetStudentId] = useState<string | undefined>(() => {
    return searchParams.get('studentId') || undefined;
  });
  const [prefillPayment, setPrefillPayment] = useState<any>(null);
  const internalTabNavRef = React.useRef(false);
  const revertingTabRef = React.useRef(false);

  useEffect(() => {
    const tabParam = searchParams.get('tab') || 'fee_structure';
    const studentIdParam = searchParams.get('studentId');

    if (revertingTabRef.current) {
      revertingTabRef.current = false;
      return;
    }

    if (internalTabNavRef.current) {
      internalTabNavRef.current = false;
      if (tabParam !== activeTab) {
        setActiveTab(tabParam);
      }
      if (studentIdParam !== null) {
        setTargetStudentId(studentIdParam || undefined);
      }
      return;
    }

    if (tabParam !== activeTab) {
      void confirmLeaveIfDirty().then((allowed) => {
        if (allowed) {
          setActiveTab(tabParam);
          if (studentIdParam !== null) {
            setTargetStudentId(studentIdParam || undefined);
          } else if (tabParam !== 'student_laser') {
            setTargetStudentId(undefined);
          }
        } else {
          revertingTabRef.current = true;
          const revertParams = new URLSearchParams(searchParams);
          revertParams.set('tab', activeTab);
          if (targetStudentId && activeTab === 'student_laser') {
            revertParams.set('studentId', targetStudentId);
          }
          setSearchParams(revertParams, { replace: true });
        }
      });
      return;
    }

    if (studentIdParam !== null) {
      setTargetStudentId(studentIdParam || undefined);
    }
  }, [searchParams]);

  const handleTabSwitch = async (
    nextTab: string,
    options?: { studentId?: string; skipGuard?: boolean }
  ) => {
    const studentChanged =
      options?.studentId !== undefined && options.studentId !== targetStudentId;
    if (nextTab === activeTab && !studentChanged) return;

    if (!options?.skipGuard) {
      const allowed = await confirmLeaveIfDirty();
      if (!allowed) return;
    }

    if (options?.studentId !== undefined) {
      setTargetStudentId(options.studentId);
    }
    setActiveTab(nextTab);

    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('tab', nextTab);
    if (options?.studentId) {
      nextParams.set('studentId', options.studentId);
    } else if (nextTab !== 'student_laser') {
      nextParams.delete('studentId');
    }
    internalTabNavRef.current = true;
    setSearchParams(nextParams);
  };

  
  const [loading, setLoading] = useState(true);
  const [studentsData, setStudentsData] = useState<any[]>([]);
  const [transactionsData, setTransactionsData] = useState<any[]>([]);
  const [cashEntriesData, setCashEntriesData] = useState<any[]>([]);
  const [feeStructures, setFeeStructures] = useState<any[]>([]);
  const [remitBillsData, setRemitBillsData] = useState<any[]>([]);
  const [academicYear, setAcademicYear] = useState<string>('2083');

  const [stats, setStats] = useState({
     collectedThisMonth: 0,
     totalOutstanding: 0,
     defaultersCount: 0,
     collectedThisYear: 0,
     collectionRate: 85,
     expectedThisMonth: 0,
     todayIncome: 0,
     todayExpense: 0,
     todayNetCash: 0,
     todayDateBS: formatBSDate(new Date()),
  });

  const fetchFeeData = () => { /* No-op, updates automatically */ };

  useEffect(() => {
     if (authLoading) return;

     let unsubSettings: any;
     let unsubStudents: any;
     let unsubTx: any;
     let unsubFees: any;
     let unsubCash: any;
     let unsubRemitBills: any;

     if (isAuthenticated && user && userRole === 'admin') {
             setLoading(true);
             
             let currentStructs: any[] = [];
             let currentSettings: any = { academicYear: '2083' };
             let currentStudents: any[] = [];
             let currentTx: any[] = [];
             let currentFees: any[] = [];
             let currentCashEntries: any[] = [];
             let currentRemitBills: any[] = [];

             const updateData = () => {
                 setFeeStructures(currentStructs);
                 setTransactionsData(currentTx);
                 setCashEntriesData(currentCashEntries);
                 setRemitBillsData(currentRemitBills);
                 setAcademicYear(currentSettings.academicYear || '2083');

                 const normalizeClsKey = (val: any) =>
                     String(val || '').replace(/^Class\s+/i, '').trim().toLowerCase();

                 const mergedStudents = currentStudents
                     .map(s => {
                         const studentFees = currentFees.filter(f => f.studentId === s.id);
                         const studentRemitBills = currentRemitBills.filter((b) => {
                             if (b.studentId) {
                                 return (
                                     b.studentId === s.id ||
                                     (s.studentId && b.studentId === s.studentId) ||
                                     (s.permanentStudentId && b.studentId === s.permanentStudentId)
                                 );
                             }
                             return (
                                 b.studentName === (s.fullName || s.name) &&
                                 normalizeClsKey(b.class) === normalizeClsKey(s.class)
                             );
                         });
                         const struct = currentStructs.find(
                             (st: any) => normalizeClsKey(st.className) === normalizeClsKey(s.class)
                         );
                         let baseFee =
                             s.monthlyFee !== undefined && s.monthlyFee !== null && s.monthlyFee !== ''
                                 ? Math.max(0, Number(s.monthlyFee) || 0)
                                 : struct?.tuition
                                 ? Math.max(0, Number(String(struct.tuition).replace(/[^0-9.]/g, '')) || 0)
                                 : 0;
                         const originalTuition = baseFee;

                         if (s.scholarshipStatus === 'Provided' && s.scholarshipAmount) {
                             baseFee = Math.max(0, baseFee - Math.max(0, Number(s.scholarshipAmount) || 0));
                         }

                         let extractedRoll = s.rollNumber || s.rollNo || '';
                         if (!extractedRoll && s.studentId && !String(s.studentId).startsWith('STU-')) {
                             const match = s.studentId.match(/^SA\d+([A-Z]*\d*)*$/i);
                             if (match) {
                                 const numPart = s.studentId.replace(/^SA/i, '');
                                 let clsStr = s.class || '';
                                 if (numPart.startsWith(clsStr)) {
                                     extractedRoll = numPart.substring(clsStr.length);
                                 } else if (numPart.startsWith('0' + clsStr)) {
                                     extractedRoll = numPart.substring(clsStr.length + 1);
                                 } else {
                                     extractedRoll = numPart;
                                 }
                             } else {
                                 extractedRoll = s.studentId;
                             }
                         }

                         const acadStatus = String(s.academicStatus || s.status || 'ACTIVE').toUpperCase();

                         return {
                             id: s.id,
                             studentId: s.permanentStudentId || s.studentId,
                             permanentStudentId: s.permanentStudentId || s.studentId,
                             rollNumber: extractedRoll,
                             name: s.fullName || s.name,
                             class: s.class,
                             section: s.section || 'A',
                             academicStatus: acadStatus,
                             billingHold: Boolean(s.billingHold),
                             monthlyFee: baseFee,
                             originalTuition: originalTuition,
                             scholarshipStatus: s.scholarshipStatus,
                             scholarshipAmount: s.scholarshipAmount,
                             examFee:
                                 s.examFee !== undefined && s.examFee !== null && s.examFee !== ''
                                     ? Math.max(0, Number(s.examFee) || 0)
                                     : struct?.exam
                                     ? Math.max(0, Number(String(struct.exam).replace(/[^0-9.]/g, '')) || 0)
                                     : 0,
                             computerFee:
                                 s.computerFee !== undefined && s.computerFee !== null && s.computerFee !== ''
                                     ? Math.max(0, Number(s.computerFee) || 0)
                                     : struct?.computer
                                     ? Math.max(0, Number(String(struct.computer).replace(/[^0-9.]/g, '')) || 0)
                                     : 0,
                             hasTransportation: s.hasTransportation || 'No',
                             transportRoute: s.transportRoute || '',
                             hasComputer: s.hasComputer || 'No',
                             transportFee: Math.max(0, Number(s.transportFee || 0)),
                             otherFee: Math.max(0, Number(s.otherFee || 0)),
                             guardianName: s.guardianName || s.fatherName || s.motherName || 'Unknown',
                             guardianPhone: s.parentPhone || s.phone || '',
                             guardianEmail: s.guardianEmail || s.parentEmail || s.email || '',
                             parentEmail: s.guardianEmail || s.parentEmail || s.email || '',
                             email: s.email || s.guardianEmail || s.parentEmail || '',
                             createdAt: s.createdAt || null,
                             fees: studentFees, // all fee records
                             remitBills: studentRemitBills
                         };
                     })
                     .filter(st => {
                         // If student is TRANSFERRED or GRADUATED, only include them if they still have pending/partial historical bills or due fees
                         if (st.academicStatus === 'TRANSFERRED' || st.academicStatus === 'GRADUATED') {
                             const hasUnpaidBills = st.remitBills.some(
                                 (b: any) => b.status === 'pending' || b.status === 'partial'
                             );
                             const hasDueFees = st.fees.some((f: any) => f.status === 'due' && Number(f.dueAmount || 0) > 0);
                             return hasUnpaidBills || hasDueFees;
                         }
                         return true;
                     });

                 setStudentsData(mergedStudents);

                 // Calculate stats
                 let outstanding = 0;
                 let collectedYear = 0;
                 
                 currentTx.forEach((tx: any) => {
                     if (tx.status === 'SUCCESS' || tx.status === 'OVERRIDE_SUCCESS') collectedYear += Number(tx.amount || 0);
                 });

                 currentFees.forEach(f => {
                     if (f.status === 'due') outstanding += Number(f.dueAmount || 0);
                 });
                 
                 const defaulterIds = new Set(currentFees.filter(f => f.status === 'due').map(f => f.studentId));
                 const defaulters = defaulterIds.size;

                 const expectedTotal = collectedYear + outstanding;
                 const rate = expectedTotal > 0 ? Math.round((collectedYear / expectedTotal) * 100) : 0;

                 // Calculate Today's Inflow, Outflow, and Net Cash
                 const todayBS = formatBSDateYMD(new Date());
                 let todayFeeIncome = 0;
                 currentTx.forEach((tx: any) => {
                     let txDate = tx.date || '';
                     if (!txDate && tx.createdAt) {
                         try {
                             txDate = formatBSDateYMD(tx.createdAt.seconds ? tx.createdAt.seconds * 1000 : tx.createdAt);
                         } catch(e) {}
                     }
                     if ((tx.status === 'SUCCESS' || tx.status === 'OVERRIDE_SUCCESS') && (txDate === todayBS || txDate.startsWith(todayBS))) {
                         todayFeeIncome += Number(tx.amount || 0);
                     }
                 });

                 let todayManualIncome = 0;
                 let todayExpense = 0;
                 currentCashEntries.forEach((entry: any) => {
                     let eDate = entry.date || '';
                     if (!eDate && entry.timestamp) {
                         try {
                             eDate = formatBSDateYMD(entry.timestamp.seconds ? entry.timestamp.seconds * 1000 : entry.timestamp);
                         } catch(e) {}
                     }
                     if (eDate === todayBS || eDate.startsWith(todayBS)) {
                         if (entry.type === 'Income' && entry.category !== 'Fee Collection') {
                             todayManualIncome += Number(entry.amount || 0);
                         } else if (entry.type === 'Expense') {
                             todayExpense += Number(entry.amount || 0);
                         }
                     }
                 });

                 const todayTotalIncome = todayFeeIncome + todayManualIncome;
                 const todayNetCash = todayTotalIncome - todayExpense;

                 let lastCollectionDate = 'N/A';
                 const sortedTx = [...currentTx].sort((a: any, b: any) => new Date(b.createdAt || b.date).getTime() - new Date(a.createdAt || a.date).getTime());
                 if (sortedTx.length > 0) {
                     lastCollectionDate = (sortedTx[0] as any).date || 'N/A';
                 }

                 setStats(prev => ({
                     ...prev,
                     academicYear: currentSettings.academicYear,
                     collectedThisMonth: 0,
                     totalOutstanding: outstanding,
                     defaultersCount: defaulters,
                     collectedThisYear: collectedYear,
                     collectionRate: Math.min(rate, 100),
                     expectedThisMonth: 0,
                     lastCollectionDate,
                     todayIncome: todayTotalIncome,
                     todayExpense: todayExpense,
                     todayNetCash: todayNetCash,
                     todayDateBS: formatBSDate(new Date())
                 }));

                 setLoading(false);
             };
             
             unsubSettings = onSnapshot(doc(db, 'settings', 'fee_structure'), (docSnap) => {
                 currentStructs = docSnap.exists() ? (docSnap.data().academic || []) : [];
                 currentSettings.academicYear = docSnap.exists() ? (docSnap.data().academicYear || '2083') : '2083';
                 updateData();
             }, (err) => { console.error('Error fetching settings:', err); });

             unsubStudents = onSnapshot(query(collection(db, 'users'), where('role', '==', 'student')), (snap) => {
                 currentStudents = snap.docs.map(d => ({ id: d.id, ...d.data() }));
                 updateData();
             }, (err) => { console.error('Error fetching students:', err); });

             unsubTx = onSnapshot(query(collection(db, 'transactions'), limit(2500)), (snap) => {
                 currentTx = snap.docs.map(d => ({ id: d.id, ...d.data() }));
                 updateData();
             }, (err) => { console.error('Error fetching transactions:', err); });

             unsubFees = onSnapshot(query(collection(db, 'studentFees'), limit(3000)), (snap) => {
                 currentFees = snap.docs.map(d => ({ id: d.id, ...d.data() }));
                 updateData();
             }, (err) => { console.error('Error fetching fees:', err); });

             unsubCash = onSnapshot(query(collection(db, 'cash_ledger'), limit(2000)), (snap) => {
                 currentCashEntries = snap.docs.map(d => ({ id: d.id, ...d.data() }));
                 updateData();
             }, (err) => { console.error('Error fetching cash ledger:', err); });

             unsubRemitBills = onSnapshot(query(collection(db, 'remitBills'), limit(3000)), (snap) => {
                 currentRemitBills = snap.docs.map(d => ({ id: d.id, ...d.data() }));
                 updateData();
             }, (err) => { console.error('Error fetching remitBills:', err); });
     } else {
             setStudentsData([]);
             setTransactionsData([]);
             setCashEntriesData([]);
             setFeeStructures([]);
             setRemitBillsData([]);
             setLoading(false);
     }

     return () => {
         if (unsubSettings) unsubSettings();
         if (unsubStudents) unsubStudents();
         if (unsubTx) unsubTx();
         if (unsubFees) unsubFees();
         if (unsubCash) unsubCash();
         if (unsubRemitBills) unsubRemitBills();
     };
  }, [user, userRole, isAuthenticated, authLoading]);

  const ALL_TABS = [
     { id: 'fee_structure', label: 'Fee Structure & Scholarships', roles: ['admin'] },
     { id: 'remit_bills_generator', label: 'Remit Bills Generator', roles: ['admin'] },
     { id: 'family_billing', label: 'Family Consolidated Billing', roles: ['admin'] },
     { id: 'simple_ledger', label: 'Cash Collection Counter', roles: ['admin'] },
     { id: 'student_laser', label: 'Student Ledger Details', roles: ['admin'] },
     { id: 'transaction_history', label: 'Daily Register & Undo Log', roles: ['admin'] },
     { id: 'audit_log', label: 'Ledger Audit Log', roles: ['admin'] },
     { id: 'reports', label: 'Collection Summary', roles: ['admin'] },
     { id: 'control_center', label: 'Governance, Closing & Backup', roles: ['admin'] },
  ];

  const TABS = ALL_TABS.filter(t => t.roles.includes(userRole));

  const scholarshipCount = studentsData.filter(s => s.scholarshipStatus === 'Provided').length;

  return (
    <div className="flex flex-col gap-6 animate-in fade-in duration-500 pb-10">
      <div className="flex flex-col md:flex-row justify-between items-start md:items-end gap-4 mb-2">
          <div>
             <h1 className="text-3xl md:text-4xl font-black text-gray-900 tracking-tight uppercase">Fee Management</h1>
             <p className="text-sm font-medium text-gray-500 mt-1 uppercase tracking-widest">Financial Overview • Academic Year {(stats as any).academicYear || '2083'}</p>
          </div>
          <div className="bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 px-4 py-2 rounded-xl shadow-xs border border-emerald-200/80 dark:border-emerald-800/50 flex items-center gap-2">
              <div className="w-2 h-2 rounded-full bg-emerald-500 shrink-0"></div>
              <span className="text-xs font-bold uppercase tracking-wide">Auto-Invoice Active</span>
          </div>
      </div>


      
      {/* Modern Bento Grid Summary */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-5 animate-in fade-in zoom-in-95 duration-700 mb-8">
        {/* Main large collection card - Daily Net Cash Collection */}
        <div className="md:col-span-8 lg:col-span-5 bg-gradient-to-br from-[#1a2b4c] to-[#111d33] rounded-[2rem] p-7 text-white relative overflow-hidden flex flex-col justify-between shadow-xl shadow-blue-900/10 min-h-[260px]">
           <div className="absolute top-0 right-0 p-6 opacity-15 pointer-events-none">
               <TrendingUp className="w-32 h-32" />
           </div>
           
           <div className="relative z-10">
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-black text-blue-200 uppercase tracking-widest">Today's Net Collection</span>
                  <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-md bg-white/10 text-emerald-300">
                    Daily Net
                  </span>
                </div>
                <TrendingUp className="w-5 h-5 text-emerald-400 shrink-0" />
              </div>

              <div className="text-4xl md:text-5xl font-black tracking-tight text-white mt-1">
                NRs. {stats.todayNetCash.toLocaleString()}
              </div>

              {/* Inflow vs Outflow side-by-side */}
              <div className="flex items-center gap-4 mt-3 pt-3 border-t border-white/10 text-xs">
                <div className="flex items-center gap-1.5">
                  <ArrowDownRight className="w-4 h-4 text-emerald-400 shrink-0" />
                  <div>
                    <span className="text-blue-300 text-[10px] font-bold block uppercase">Today's Inflow</span>
                    <span className="font-black text-emerald-300">NRs. {stats.todayIncome.toLocaleString()}</span>
                  </div>
                </div>
                <div className="h-6 w-px bg-white/15"></div>
                <div className="flex items-center gap-1.5">
                  <ArrowUpRight className="w-4 h-4 text-rose-400 shrink-0" />
                  <div>
                    <span className="text-blue-300 text-[10px] font-bold block uppercase">Today's Expense</span>
                    <span className="font-black text-rose-300">NRs. {stats.todayExpense.toLocaleString()}</span>
                  </div>
                </div>
              </div>
           </div>
           
           <div className="relative z-10 mt-5 flex flex-col gap-2 pt-2 border-t border-white/10">
              <div className="flex justify-between items-center text-xs font-semibold text-blue-200">
                <span>Yearly Collected: <strong className="text-white font-black">NRs. {stats.collectedThisYear.toLocaleString()}</strong></span>
                <span className="text-[11px] font-black px-2 py-0.5 rounded bg-blue-500/20 text-blue-200">
                  Rate: {stats.collectionRate}%
                </span>
              </div>
              <div className="w-full bg-blue-950/80 rounded-full h-2 overflow-hidden">
                 <div className="bg-gradient-to-r from-blue-400 to-emerald-400 h-full rounded-full transition-all duration-700 ease-out" style={{ width: `${stats.collectionRate}%` }}></div>
              </div>
              <p className="text-[10px] text-blue-300/90 font-medium">Date: {stats.todayDateBS}</p>
           </div>
        </div>

        {/* Middle Stack cards */}
        <div className="md:col-span-4 lg:col-span-3 flex flex-col gap-5">
            <div className="bg-red-50 rounded-[2rem] p-7 flex-1 flex flex-col justify-center border border-red-100 relative overflow-hidden group hover:bg-red-100/80 transition-colors shadow-sm">
                 <div className="absolute -right-4 -top-4 w-28 h-28 bg-red-200/50 rounded-full group-hover:scale-110 transition-transform duration-500"></div>
                 <AlertTriangle className="w-8 h-8 text-red-500 mb-4 inline-block relative z-10" />
                 <p className="text-xs font-bold text-red-600 uppercase tracking-widest relative z-10">Total Outstanding</p>
                 <p className="text-3xl font-black text-gray-900 mt-1 relative z-10 tracking-tight">NRs. {stats.totalOutstanding.toLocaleString()}</p>
            </div>
            
            <div 
               className="bg-orange-50 rounded-[2rem] p-7 flex-1 flex items-center justify-between border border-orange-100 cursor-pointer hover:bg-orange-100/80 transition-colors shadow-sm relative overflow-hidden group"
               onClick={() => void handleTabSwitch('simple_ledger')}
            >
               <div className="absolute -right-4 -bottom-4 w-24 h-24 bg-orange-200/50 rounded-full group-hover:scale-110 transition-transform duration-500"></div>
               <div className="relative z-10">
                  <p className="text-xs font-bold text-orange-600 uppercase tracking-widest">Defaulters</p>
                  <p className="text-3xl font-black text-gray-900 mt-1 tracking-tight">{stats.defaultersCount}</p>
               </div>
               <Users className="w-10 h-10 text-orange-400 relative z-10" />
            </div>
        </div>

        {/* Right side scholarship cards */}
        <div className="md:col-span-12 lg:col-span-4 grid grid-cols-1 sm:grid-cols-2 lg:flex lg:flex-col gap-5">
            <div className="bg-white rounded-[2rem] p-5 sm:p-7 flex-1 flex flex-col justify-center border border-gray-100 shadow-sm relative overflow-hidden group hover:shadow-md transition-shadow">
                 <div className="absolute bottom-0 right-0 w-32 h-32 bg-purple-50 rounded-tl-full opacity-50 group-hover:scale-110 transition-transform duration-500"></div>
                 <GraduationCap className="w-8 h-8 text-purple-500 mb-4 relative z-10" />
                 <p className="text-xs font-bold text-gray-400 uppercase tracking-widest relative z-10">Scholarships Active</p>
                 <p className="text-2xl md:text-3xl font-black text-gray-900 mt-1 relative z-10">{scholarshipCount} <span className="text-lg text-gray-400 font-bold">Students</span></p>
            </div>
            
            <div className="bg-white rounded-[2rem] p-5 sm:p-7 flex-1 flex flex-col justify-center border border-gray-100 shadow-sm relative overflow-hidden group hover:shadow-md transition-shadow">
                 <div className="absolute bottom-0 right-0 w-32 h-32 bg-blue-50 rounded-tl-full opacity-50 group-hover:scale-110 transition-transform duration-500"></div>
                 <Wallet className="w-8 h-8 text-blue-500 mb-4 relative z-10" />
                 <p className="text-xs font-bold text-gray-400 uppercase tracking-widest relative z-10">Monthly Waiver Total</p>
                 <p className="text-2xl md:text-3xl font-black text-gray-900 mt-1 relative z-10">NRs. {studentsData.reduce((acc, s) => acc + (s.scholarshipStatus === 'Provided' ? Number(s.scholarshipAmount||0) : 0), 0).toLocaleString()}</p>
            </div>
        </div>
      </div>

      {/* Main Tabs Navigation */}
      <div className="overflow-x-auto custom-scrollbar mb-8 pb-2">
         <div className="flex gap-2 min-w-max bg-gray-100/60 p-2 rounded-2xl border border-gray-200">
            {TABS.map(tab => (
               <button 
                  type="button"
                  key={tab.id}
                  onClick={() => void handleTabSwitch(tab.id)}
                  className={`erp-btn erp-tab-btn px-5 py-3 text-xs md:text-sm font-black uppercase tracking-wider rounded-xl flex-1 text-center whitespace-nowrap shrink-0 ${ 
                      activeTab === tab.id 
                        ? 'erp-btn-primary shadow-sm' 
                        : 'erp-btn-ghost text-gray-600' 
                  }`}
               >
                  {tab.label}
               </button>
            ))}
         </div>
      </div>

      {/* Active Tab Content */}
      <div className="min-h-[500px]">
         {loading ? (
             <div className="space-y-4">
               <div className="w-full h-12 bg-white rounded-xl shadow-sm border border-gray-100 flex items-center px-4">
                 <div className="w-1/4 h-6 bg-gray-200 rounded animate-pulse"></div>
               </div>
               <div className="w-full bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden divide-y divide-gray-100">
                  {[1, 2, 3, 4, 5].map(i => (
                    <div key={i} className="p-4 flex gap-4 items-center">
                       <div className="w-12 h-12 bg-gray-200 rounded-lg animate-pulse"></div>
                       <div className="flex-1 space-y-2">
                          <div className="w-1/4 h-4 bg-gray-200 rounded animate-pulse"></div>
                          <div className="w-1/3 h-3 bg-gray-100 rounded animate-pulse"></div>
                       </div>
                       <div className="w-32 h-8 bg-gray-200 rounded-full animate-pulse"></div>
                    </div>
                  ))}
               </div>
             </div>
         ) : (
             <>
                 <div className={activeTab === 'simple_ledger' ? 'block' : 'hidden'}>
                   <SimpleStudentLedgerTab 
                       students={studentsData} 
                       transactions={transactionsData} 
                       remitBills={remitBillsData}
                       academicYear={academicYear}
                       onRefresh={fetchFeeData} 
                       prefillPayment={prefillPayment}
                       onPrefillClear={() => setPrefillPayment(null)}
                       onViewStudentLedger={(studentId) => {
                         void handleTabSwitch('student_laser', { studentId });
                       }}
                       isActive={activeTab === 'simple_ledger'}
                     />
                 </div>

                 {activeTab === 'student_laser' && (
                     <div className="mt-4">
                        <StudentLedgerDetailTab 
                            students={studentsData} 
                            transactions={transactionsData} 
                            remitBills={remitBillsData}
                            academicYear={academicYear}
                            onRefresh={fetchFeeData} 
                            initialStudentId={targetStudentId}
                            onSelectStudent={(studentId) => setTargetStudentId(studentId)}
                         />
                     </div>
                 )}

                 {activeTab === 'fee_structure' && (
                     <div className="-mt-8">
                       <FeeStructure />
                     </div>
                 )}


                  {activeTab === 'transaction_history' && (
                      <div className="mt-4">
                         <TransactionHistoryTab 
                            transactionsData={transactionsData} 
                            studentsData={studentsData} 
                            onRefresh={fetchFeeData} 
                         />
                      </div>
                  )}

                  {activeTab === 'audit_log' && (
                      <div className="mt-4">
                         <LedgerAuditLogTab 
                            transactions={transactionsData} 
                            students={studentsData} 
                         />
                      </div>
                  )}
                 
                 {activeTab === 'reports' && (
                   <ReportsAnalyticsTab 
                     students={studentsData} 
                     transactions={transactionsData} 
                     remitBills={remitBillsData}
                     academicYear={academicYear}
                   />
                 )}

                 {activeTab === 'family_billing' && (
                     <div className="mt-4">
                        <FamilyConsolidatedBillingTab
                            students={studentsData}
                            remitBills={remitBillsData}
                            academicYear={academicYear}
                            onRefresh={fetchFeeData}
                            onViewStudentLedger={(studentId) => {
                              void handleTabSwitch('student_laser', { studentId });
                            }}
                         />
                     </div>
                 )}

                 {activeTab === 'remit_bills_generator' && (
                     <RemitBillsGeneratorTab 
                        students={studentsData} 
                        onRefresh={fetchFeeData} 
                        onCollectGuardianCash={(prefill) => {
                          setPrefillPayment(prefill);
                          void handleTabSwitch('simple_ledger', { skipGuard: true });
                        }}
                      />
                 )}

                 {activeTab === 'control_center' && (
                     <FeeControlCenterTab
                        students={studentsData}
                        transactions={transactionsData}
                        remitBills={remitBillsData}
                        cashEntries={cashEntriesData}
                        academicYear={academicYear}
                     />
                 )}
             </>
         )}
      </div>

    </div>
  );
}
