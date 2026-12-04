import React, { useState, useEffect } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { Helmet } from 'react-helmet-async';
import { HelpCircle, Search, Edit2, Trash2, Plus, ArrowUp, ArrowDown, ChevronDown, ChevronUp, MapPin, Mail, Phone } from 'lucide-react';
import { motion, AnimatePresence, LayoutGroup } from 'motion/react';
import { showAppConfirm } from '../lib/appDialog';

const initialFAQs = [
  // GENERAL & LOCATION
  {
    id: 1001, category: "General",
    question: "Where is Shikshantar Academy located?",
    answer: "Shikshantar Academy is located in Karjanha Municipality, Ward No. 05, Bastipur, Siraha District, Madhesh Province, Nepal (Postal Code: 56500). Our campus serves families across Bastipur, Karjanha, and neighboring Siraha villages.",
    published: true, order: 0
  },
  {
    id: 1002, category: "General",
    question: "Who is the Principal and how long has the school been established?",
    answer: "Established in 2072 B.S. (now celebrating 11 years of academic excellence), Shikshantar Academy is led by Founder Principal Mr. Pappu Kumar Jha alongside a dedicated team of 20 experienced educators.",
    published: true, order: 1
  },
  {
    id: 1003, category: "General",
    question: "How can parents contact the Shikshantar Academy office?",
    answer: "You can reach the school office at +977 9709867048 or +977 9807790805, email academyshikshantar@gmail.com, or visit the school in Bastipur, Karjanha-05, Siraha during school hours (Sunday to Friday, 9:30 AM – 4:00 PM).",
    published: true, order: 2
  },
  // ADMISSIONS
  {
    id: 1, category: "Admissions",
    question: "Why choose Shikshantar Academy for my child?",
    answer: "Shikshantar Academy offers quality English-medium education from Playgroup to Class 10 following the CDC Nepal curriculum, interactive BALA (Building as a Learning Aid) classrooms, Science & Computer labs, safe school bus transport, and a transparent digital portal for parents.",
    published: true, order: 0
  },
  {
    id: 2, category: "Admissions",
    question: "What is the admission process and what documents are required?",
    answer: "Parents can check live seat availability on the Admission page and visit the school office in Bastipur for offline verification and admission. Please bring: student's Birth Certificate, Transfer/Character Certificate and previous marksheet (for Class 1 and above), 2 passport-size photos, and guardian's citizenship copy.",
    published: true, order: 1
  },
  {
    id: 3, category: "Admissions",
    question: "What is the minimum age requirement for Play Group and Class 1?",
    answer: "Children should be at least 3.5 years old at the start of the academic session (Baisakh) for Play Group / Montessori, and at least 5 years old for admission to Class 1.",
    published: true, order: 2
  },
  {
    id: 4, category: "Admissions",
    question: "Is there an entrance test for new admissions?",
    answer: "For Play Group to Class 5, only an informal friendly interaction is conducted. For Class 6 to Class 9, a short basic assessment in English, Nepali, and Mathematics helps us place the student with the right academic support.",
    published: true, order: 3
  },
  // FEES
  {
    id: 5, category: "Fee & Payment",
    question: "Where can I check the class-wise fee structure for 2083 B.S.?",
    answer: "Complete class-wise fees from Playgroup to Class 10—including Admission Fee, Annual Charges, Monthly Tuition, Examination, Computer Lab, and village-wise School Bus transport fares—are published on our Fee Structure page and in the school office.",
    published: true, order: 0
  },
  {
    id: 6, category: "Fee & Payment",
    question: "What payment methods are accepted for school fees?",
    answer: "Shikshantar Academy follows a strict physical cash-only fee policy. All fees must be paid in physical cash at the school administration office counter (no online wallets, QR, or bank transfers). Every payment generates an official numbered receipt synced to the student's digital ledger.",
    published: true, order: 1
  },
  {
    id: 7, category: "Fee & Payment",
    question: "When are monthly school fees due and how are records tracked?",
    answer: "Monthly fees follow the Nepali B.S. calendar (Baisakh to Chaitra) and should be cleared by the 15th of each B.S. month. Term fee clearance is required before terminal examinations. Parents can view paid receipts, current dues, and previous session balances anytime in their portal Account tab.",
    published: true, order: 2
  },
  {
    id: 8, category: "Fee & Payment",
    question: "Are scholarships, sibling discounts, or fee concessions available?",
    answer: "Yes. Shikshantar Academy provides merit scholarships for top rankers, sibling concessions for families with multiple enrolled children, and need-based support approved by the school administration.",
    published: true, order: 3
  },
  // ACADEMICS
  {
    id: 101, category: "Academics",
    question: "Which curriculum and grade levels does Shikshantar Academy offer?",
    answer: "We offer classes from Play Group (Montessori) through Class 10 (SEE preparation), strictly following the national curriculum prescribed by the Curriculum Development Centre (CDC), Government of Nepal.",
    published: true, order: 0
  },
  {
    id: 9, category: "Academics",
    question: "What medium of instruction is followed in classrooms?",
    answer: "All core subjects—including Mathematics, Science, Computer, and English—are taught in English medium, while Nepali and Social Studies are taught per CDC Nepal guidelines to build strong bilingual proficiency.",
    published: true, order: 1
  },
  {
    id: 10, category: "Academics",
    question: "How many examinations are conducted in an academic year?",
    answer: "Four formal evaluations are held every B.S. academic year: First Terminal, Second Terminal, Third Terminal, and Final Examination, alongside regular class tests and practical assessments.",
    published: true, order: 2
  },
  {
    id: 11, category: "Academics",
    question: "How can students and parents check exam results and report cards?",
    answer: "Once results are published by the administration, students and parents can log into the portal or open the Result page using their Student ID / Roll Number to view subject-wise grades and download report cards.",
    published: true, order: 3
  },
  {
    id: 12, category: "Academics",
    question: "What grading scale is used for evaluation?",
    answer: "We follow the official Government of Nepal CDC letter grading system (A+, A, B+, B, C+, C, D, and NG) with transparent marksheets and teacher remarks.",
    published: true, order: 4
  },
  // SCHOOL LIFE
  {
    id: 13, category: "School Life",
    question: "What are the regular school timings?",
    answer: "Regular classes run from 9:30 AM to 4:00 PM (Sunday to Friday). Any seasonal winter or summer timing adjustments are announced in advance on the Notice Board.",
    published: true, order: 0
  },
  {
    id: 19, category: "School Life",
    question: "Does the school provide bus transport service?",
    answer: "Yes, Shikshantar Academy operates safe school bus routes covering Bastipur, Karjanha, and surrounding Siraha villages. Village-wise monthly bus fares are listed transparently on the Fee Structure page.",
    published: true, order: 1
  },
  {
    id: 14, category: "School Life",
    question: "What classroom and campus facilities are available for students?",
    answer: "Our campus features ventilated BALA (Building as a Learning Aid) classrooms with educational wall paintings, a Computer Lab, Science Laboratory, Library, sports playground, safe drinking water, and separate clean restrooms.",
    published: true, order: 2
  },
  {
    id: 15, category: "School Life",
    question: "How does the school share holidays, exam schedules, and urgent notices?",
    answer: "All official notices, exam routines, and the Nepali B.S. Academic Calendar are published live on the portal Notice Board, and urgent updates are shared directly with parents via phone or WhatsApp.",
    published: true, order: 3
  },
  // TECHNICAL/PORTAL
  {
    id: 16, category: "Portal & Technical",
    question: "How do students and parents get portal login access?",
    answer: "After admission and registration, the school administration approves your account and issues your official Student ID and portal access. Contact the school office if your account is pending approval.",
    published: true, order: 0
  },
  {
    id: 17, category: "Portal & Technical",
    question: "What should I do if I forget my portal password?",
    answer: "Visit or call the school administration office (+977 9709867048 / +977 9807790805) so an administrator can verify your Student ID and help reset your portal password securely.",
    published: true, order: 1
  },
  {
    id: 18, category: "Portal & Technical",
    question: "What information can parents check after logging into the portal?",
    answer: "Parents and students can view real-time fee statements and digital cash receipts, current and previous session dues, published terminal exam results, the B.S. academic calendar, and school announcements from any mobile or computer.",
    published: true, order: 2
  }
];

export default function FAQ() {
  const [faqs, setFaqs] = useState(initialFAQs);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategory, setSelectedCategory] = useState("All");
  const [openIds, setOpenIds] = useState<number[]>([]);
  
  const { isAuthenticated, userRole } = useAuth();
  const trueAdmin = isAuthenticated && userRole === 'admin';
  const [previewAsStudent, setPreviewAsStudent] = useState(false);
  const isAdmin = trueAdmin && !previewAsStudent;
  
  // Admin Filter States
  const [adminStatusFilter, setAdminStatusFilter] = useState("All");
  
  // Modal Edit State
  const [isEditing, setIsEditing] = useState(false);
  const [editingFaq, setEditingFaq] = useState<any>(null);
  const [toast, setToast] = useState('');

  const categories = ["All", "General", "Admissions", "Fee & Payment", "Academics", "School Life", "Portal & Technical"];
  
  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 3000);
  };

  const toggleAccordion = (id: number) => {
    setOpenIds((prev) => (prev.includes(id) ? [] : [id]));
  };

  const handleSaveModal = (e: React.FormEvent) => {
    e.preventDefault();
    if (editingFaq.id) {
      setFaqs(faqs.map(f => f.id === editingFaq.id ? editingFaq : f));
      showToast("✓ FAQ saved successfully");
    } else {
      const newFaq = {
        ...editingFaq,
        id: Date.now(),
        order: faqs.filter(f => f.category === editingFaq.category).length + 1
      };
      setFaqs([...faqs, newFaq]);
      showToast("✓ FAQ added successfully");
    }
    setIsEditing(false);
    setEditingFaq(null);
  };

  const handleDelete = async (id: number) => {
    if (await showAppConfirm("Delete this question? Students will no longer see it.")) {
      setFaqs(faqs.filter(f => f.id !== id));
    }
  };

  const handleToggleStatus = (id: number) => {
    setFaqs(faqs.map(f => f.id === id ? { ...f, published: !f.published } : f));
  };

  const moveFaq = (id: number, direction: 'up' | 'down') => {
    const f = faqs.find(x => x.id === id);
    if (!f) return;
    const catFaqs = faqs.filter(x => x.category === f.category).sort((a,b) => a.order - b.order);
    const index = catFaqs.findIndex(x => x.id === id);
    if (direction === 'up' && index > 0) {
      const tempOrder = catFaqs[index].order;
      catFaqs[index].order = catFaqs[index - 1].order;
      catFaqs[index - 1].order = tempOrder;
    } else if (direction === 'down' && index < catFaqs.length - 1) {
      const tempOrder = catFaqs[index].order;
      catFaqs[index].order = catFaqs[index + 1].order;
      catFaqs[index + 1].order = tempOrder;
    }
    
    // Merge back
    const updated = faqs.map(x => {
      const match = catFaqs.find(c => c.id === x.id);
      return match ? match : x;
    });
    setFaqs(updated);
  };

  const filteredFAQs = faqs.filter(faq => {
    const matchesSearch = 
      faq.question.toLowerCase().includes(searchTerm.toLowerCase()) ||
      faq.answer.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesCategory = 
      selectedCategory === "All" || 
      faq.category === selectedCategory;
    const matchesStatus = 
      !isAdmin ? faq.published === true : 
      (adminStatusFilter === "All" ? true :
       adminStatusFilter === "Published" ? faq.published : !faq.published);
    return matchesSearch && matchesCategory && matchesStatus;
  }).sort((a,b) => a.order - b.order);

  const getCategoryColor = (cat: string) => {
    switch (cat) {
      case 'General': return 'bg-slate-100 text-slate-700';
      case 'Admissions': return 'bg-blue-100 text-blue-700';
      case 'Fee & Payment': return 'bg-green-100 text-green-700';
      case 'Academics': return 'bg-indigo-100 text-indigo-700';
      case 'School Life': return 'bg-orange-100 text-orange-700';
      case 'Portal & Technical': return 'bg-purple-100 text-purple-700';
      default: return 'bg-gray-100 text-gray-700';
    }
  };

  // Group by category for display
  const groupedFAQs: { [key: string]: typeof filteredFAQs } = {};
  filteredFAQs.forEach(f => {
    if (!groupedFAQs[f.category]) groupedFAQs[f.category] = [];
    groupedFAQs[f.category].push(f);
  });

  return (
    <div className="min-h-screen bg-[#F5F6FA] pb-12 pt-6">
      <Helmet>
        <title>FAQ &amp; Help | Shikshantar Academy School - Bastipur, Karjanha, Siraha</title>
        <meta name="description" content="Frequently asked questions about Shikshantar Academy School in Bastipur, Karjanha, Siraha: admissions, Principal Pappu Kumar Jha, fees, contact info, and school bus." />
        <link rel="canonical" href="https://www.shikshantaracademy.edu.np/faq" />
      </Helmet>
      
      <div className="max-w-[1000px] mx-auto px-4">
        
        {toast && (
          <div className="fixed top-4 right-4 z-50 bg-green-50 text-green-700 px-4 py-3 rounded shadow border border-green-200">
            {toast}
          </div>
        )}

        {/* HEADER */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
          <div>
            <h1 className="text-2xl md:text-3xl font-bold text-primary flex items-center gap-2">
               <HelpCircle className="w-8 h-8 text-blue-600" />
               Frequently Asked Questions
            </h1>
            <p className="text-gray-500 mt-1 md:text-base text-sm">Find answers to common questions about Shikshantar Academy</p>
          </div>
          {trueAdmin && (
            <div className="flex flex-wrap gap-2">
              <button 
                onClick={() => setPreviewAsStudent(!previewAsStudent)} 
                className={`text-sm font-bold px-3 py-1.5 rounded border transition-colors ${previewAsStudent ? 'bg-orange-100 text-orange-700 border-orange-200' : 'bg-white text-gray-700 border-gray-300'}`}
              >
                {previewAsStudent ? 'Exit Preview' : 'Preview as Student'}
              </button>
              {!previewAsStudent && (
                <button 
                  onClick={() => { setEditingFaq({ category: 'Admissions', question: '', answer: '', published: true }); setIsEditing(true); }}
                  className="bg-primary text-white text-sm font-bold px-3 py-1.5 rounded flex items-center gap-1 hover:bg-primary-dark"
                >
                  <Plus className="w-4 h-4" /> Add New Question
                </button>
              )}
            </div>
          )}
        </div>

        {/* SEARCH & FILTERS */}
        {!isAdmin && (
          <div className="mb-8">
            <div className="relative mb-4">
              <Search className="w-5 h-5 text-gray-400 absolute left-4 top-1/2 -translate-y-1/2" />
              <input 
                type="text" 
                placeholder="Search questions..." 
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                className="w-full pl-12 pr-4 py-3 rounded-lg border border-gray-200 shadow-sm focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white"
              />
            </div>
            {searchTerm && filteredFAQs.length === 0 && (
              <p className="text-gray-500 p-4 text-center">No questions found for '{searchTerm}'. Contact us at +977 9709867048, +977 9807790805</p>
            )}
            <div className="flex gap-2 overflow-x-auto pb-2 scrollbar-hide relative z-10">
              {categories.map(cat => (
                <button 
                  key={cat}
                  onClick={() => setSelectedCategory(cat)}
                  className={`relative shrink-0 px-4 py-1.5 rounded-full text-sm font-semibold transition-all duration-300 ${selectedCategory === cat ? 'text-white' : 'bg-white text-gray-600 border border-gray-200 hover:bg-gray-50'}`}
                >
                  {selectedCategory === cat && (
                    <motion.div 
                      layoutId="activeCategoryBg"
                      className="absolute inset-0 bg-[var(--primary)] rounded-full -z-10"
                      transition={{ type: "spring", stiffness: 380, damping: 30 }}
                    />
                  )}
                  <span className="relative z-10">
                    {cat} {cat !== 'All' && `(${faqs.filter(f => f.category === cat && (isAdmin || f.published)).length})`}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* ADMIN TOOLBAR */}
        {isAdmin && (
          <div className="bg-white p-4 rounded-xl shadow-[0_2px_8px_rgba(0,0,0,0.08)] mb-6 flex flex-col md:flex-row gap-4 justify-between items-end">
             <div className="flex flex-col md:flex-row gap-4 w-full md:w-auto">
               <div className="flex flex-col">
                 <label className="text-xs font-bold text-gray-500 uppercase mb-1">Filter Category</label>
                 <select value={selectedCategory} onChange={e => setSelectedCategory(e.target.value)} className="border border-gray-200 rounded p-2 text-sm border-primary text-primary min-w-[150px]">
                   {categories.map(c => <option key={c} value={c}>{c}</option>)}
                 </select>
               </div>
               <div className="flex flex-col">
                 <label className="text-xs font-bold text-gray-500 uppercase mb-1">Status</label>
                 <select value={adminStatusFilter} onChange={e => setAdminStatusFilter(e.target.value)} className="border border-gray-200 rounded p-2 text-sm border-primary text-primary min-w-[120px]">
                   <option value="All">All</option>
                   <option value="Published">Published</option>
                   <option value="Draft">Draft</option>
                 </select>
               </div>
               <div className="flex flex-col w-full md:w-[250px]">
                 <label className="text-xs font-bold text-gray-500 uppercase mb-1">Search</label>
                 <div className="relative">
                    <Search className="w-4 h-4 text-gray-400 absolute left-2 top-1/2 -translate-y-1/2" />
                    <input type="text" placeholder="Search..." value={searchTerm} onChange={e => setSearchTerm(e.target.value)} className="border border-gray-200 rounded p-2 pl-8 text-sm w-full border-primary text-primary" />
                 </div>
               </div>
             </div>
             <button className="whitespace-nowrap px-4 py-2 border border-gray-200 text-gray-700 bg-white rounded font-semibold text-sm hover:text-primary w-full md:w-auto">
               Export FAQ as PDF
             </button>
          </div>
        )}

        {/* FAQ LIST */}
        <div className="space-y-8">
          {Object.keys(groupedFAQs).map(catName => (
            <div key={catName}>
               {!isAdmin && <h2 className="text-sm font-bold text-primary uppercase tracking-widest mb-3 flex items-center gap-2">
                 📝 {catName.toUpperCase()} ({groupedFAQs[catName].length})
               </h2>}
                <LayoutGroup id={catName}>
                  <div className="space-y-3">
                 {groupedFAQs[catName].map(faq => (
                   isAdmin ? (
                     // ADMIN CARD
                     <div key={faq.id} className="relative rounded-xl group transition-all duration-300">
                       {/* Outer Glow Bloom aura */}
                       <div className="absolute inset-2 bg-gradient-to-r from-[#0a3d62] via-[#0284c7] to-[#F0A500] opacity-0 group-hover:opacity-30 blur-2xl transition-all duration-500 rounded-xl -z-10 group-hover:scale-102 pointer-events-none" />

                       {/* Boundary box with rotating gradient for lightning border effect */}
                       <div className="relative w-full h-full rounded-xl overflow-hidden p-[2px] bg-gray-150 dark:bg-slate-800 transition-colors duration-300 group-hover:bg-transparent flex flex-col shadow-sm">
                         {/* Spinning lightning border */}
                         <div className="absolute inset-[-180%] bg-[conic-gradient(from_0deg,#0a3d62,#0284c7,#F0A500,#fbbf24,#0ea5e9,#0a3d62)] animate-[spin_4s_linear_infinite] opacity-25 group-hover:opacity-100 transition-opacity duration-300 z-0 pointer-events-none" />

                         {/* Inner masked content card */}
                         <div className="relative w-full h-full bg-white dark:bg-slate-900 rounded-[10px] p-4 flex flex-col md:flex-row gap-4 z-10 overflow-hidden flex-1">
                           <div className="flex-1">
                              <div className="flex justify-between items-start mb-2">
                                 <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${getCategoryColor(faq.category)}`}>
                                   {faq.category}
                                 </span>
                                 <div className="flex gap-2 text-gray-400">
                                   <button onClick={() => { setEditingFaq(faq); setIsEditing(true); }} className="hover:text-blue-600"><Edit2 className="w-4 h-4" /></button>
                                   <button onClick={() => handleDelete(faq.id)} className="hover:text-red-600"><Trash2 className="w-4 h-4" /></button>
                                 </div>
                              </div>
                              <h3 className="font-bold text-gray-900 dark:text-white mb-1">Q: {faq.question}</h3>
                              <p className="text-sm text-gray-600 dark:text-slate-300 mb-4 line-clamp-2">A: {faq.answer}</p>
                              
                              <div className="flex items-center gap-6 pt-3 border-t border-gray-100 dark:border-slate-800">
                                 <button onClick={() => handleToggleStatus(faq.id)} className="flex items-center gap-1.5 text-xs font-bold">
                                   <div className={`w-2.5 h-2.5 rounded-full ${faq.published ? 'bg-green-500' : 'bg-gray-300'}`}></div>
                                   <span className={faq.published ? 'text-gray-700 dark:text-slate-300' : 'text-gray-400'}>{faq.published ? 'Published' : 'Draft'}</span>
                                 </button>
                                 <span className="text-xs font-bold text-gray-400 border-l pl-6 dark:border-slate-800">Order: {faq.order}</span>
                                 <div className="flex gap-2 ml-auto">
                                   <button onClick={() => moveFaq(faq.id, 'up')} className="text-xs font-bold text-gray-500 hover:text-primary flex items-center gap-1"><ArrowUp className="w-3.5 h-3.5"/> Move Up</button>
                                   <button onClick={() => moveFaq(faq.id, 'down')} className="text-xs font-bold text-gray-500 hover:text-primary flex items-center gap-1"><ArrowDown className="w-3.5 h-3.5"/> Move Down</button>
                                 </div>
                              </div>
                           </div>
                         </div>
                       </div>
                     </div>
                   ) : (
                     // STUDENT ACCORDION
                     <motion.div 
                       layout
                       initial={{ opacity: 0, y: 12 }}
                       animate={{ opacity: 1, y: 0 }}
                       exit={{ opacity: 0, scale: 0.95 }}
                       transition={{ duration: 0.3, ease: "easeOut" }}
                       key={faq.id} 
                       className="relative rounded-xl group transition-all duration-300"
                     >
                       {/* Outer Glow Bloom aura */}
                       <div className="absolute inset-2 bg-gradient-to-r from-[#0a3d62] via-[#0284c7] to-[#F0A500] opacity-0 group-hover:opacity-35 blur-2xl transition-all duration-500 rounded-xl -z-10 group-hover:scale-102 pointer-events-none" />

                       {/* Boundary box with rotating gradient for lightning border effect */}
                       <div className="relative w-full h-full rounded-xl overflow-hidden p-[2px] bg-gray-150 dark:bg-slate-800 transition-colors duration-300 group-hover:bg-transparent flex flex-col shadow-sm">
                         {/* Spinning lightning border */}
                         <div className="absolute inset-[-180%] bg-[conic-gradient(from_0deg,#0a3d62,#0284c7,#F0A500,#fbbf24,#0ea5e9,#0a3d62)] animate-[spin_4s_linear_infinite] opacity-25 group-hover:opacity-100 transition-opacity duration-300 z-0 pointer-events-none" />

                         {/* Inner masked content card */}
                         <div className="relative w-full h-full bg-white dark:bg-slate-900 rounded-[10px] flex flex-col z-10 overflow-hidden flex-1">
                           <button 
                             onClick={() => toggleAccordion(faq.id)} 
                             className={`w-full p-4 flex gap-4 items-start text-left transition-all ${openIds.includes(faq.id) ? 'border-l-4 border-blue-500 bg-blue-50/10' : 'border-l-4 border-transparent hover:bg-gray-50/50'}`}
                           >
                             <span className="text-lg">❓</span>
                             <span className={`flex-1 text-[15px] font-semibold mt-0.5 transition-colors ${openIds.includes(faq.id) ? 'text-blue-600 font-bold dark:text-blue-400' : 'text-gray-800 dark:text-slate-100'}`}>
                               {faq.question}
                             </span>
                             <motion.span 
                               animate={{ rotate: openIds.includes(faq.id) ? 180 : 0 }}
                               transition={{ duration: 0.25, ease: "easeInOut" }}
                               className="text-gray-400 shrink-0 mt-0.5"
                             >
                               <ChevronDown className="w-5 h-5" />
                             </motion.span>
                           </button>
                           <AnimatePresence initial={false}>
                             {openIds.includes(faq.id) && (
                               <motion.div 
                                 key={`content-${faq.id}`}
                                 initial={{ height: 0, opacity: 0 }} 
                                 animate={{ 
                                   height: 'auto', 
                                   opacity: 1,
                                   transition: {
                                     height: { duration: 0.3, ease: [0.04, 0.62, 0.23, 0.98] },
                                     opacity: { duration: 0.2, delay: 0.05 }
                                   }
                                 }} 
                                 exit={{ 
                                   height: 0, 
                                   opacity: 0,
                                   transition: {
                                     height: { duration: 0.2, ease: [0.04, 0.62, 0.23, 0.98] },
                                     opacity: { duration: 0.1 }
                                   }
                                 }} 
                                 className="overflow-hidden"
                               >
                                 <div className="p-4 pt-0 pl-12 pr-6 border-t border-transparent text-[#555] dark:text-slate-300 text-sm leading-[1.7] whitespace-pre-wrap">
                                   {faq.answer}
                                   
                                   <div className="mt-4 pt-3 border-t border-gray-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center gap-2">
                                      <span className="text-xs text-gray-400">💬 Still have questions?</span>
                                      <a 
                                        href={typeof navigator !== 'undefined' && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ? "mailto:academyshikshantar@gmail.com" : "https://mail.google.com/mail/?view=cm&fs=1&to=academyshikshantar@gmail.com"}
                                        target={typeof navigator !== 'undefined' && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ? undefined : "_blank"}
                                        rel={typeof navigator !== 'undefined' && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ? undefined : "noopener noreferrer"}
                                        className="text-xs font-bold text-blue-600 border border-blue-200 bg-blue-50 px-3 py-1 rounded w-max hover:bg-blue-100 dark:hover:bg-blue-900/40 transition-colors"
                                      >
                                        Contact School Office
                                      </a>
                                   </div>
                                 </div>
                               </motion.div>
                             )}
                           </AnimatePresence>
                         </div>
                       </div>
                     </motion.div>
                   )
                 ))}
                  </div>
                </LayoutGroup>
            </div>
          ))}
        </div>

        {/* CONTACT CARD */}
        {!isAdmin && (
          <div className="mt-12 relative rounded-2xl group transition-all duration-300">
            {/* Outer Glow Bloom aura */}
            <div className="absolute inset-2 bg-gradient-to-r from-[#0a3d62] via-[#0284c7] to-[#F0A500] opacity-0 group-hover:opacity-35 blur-2xl transition-all duration-500 rounded-2xl -z-10 group-hover:scale-102 pointer-events-none" />

            {/* Boundary box with rotating gradient for lightning border effect */}
            <div className="relative w-full h-full rounded-2xl overflow-hidden p-[2.5px] bg-gray-150 dark:bg-slate-800 transition-colors duration-300 group-hover:bg-transparent flex flex-col shadow-xl">
              {/* Spinning lightning border */}
              <div className="absolute inset-[-180%] bg-[conic-gradient(from_0deg,#0a3d62,#0284c7,#F0A500,#fbbf24,#0ea5e9,#0a3d62)] animate-[spin_5s_linear_infinite] opacity-35 group-hover:opacity-100 transition-opacity duration-300 z-0 pointer-events-none" />

              {/* Inner masked content card */}
              <div className="relative w-full h-full bg-primary text-white rounded-[14px] p-6 md:p-8 text-center z-10 overflow-hidden flex-1">
                 <div className="absolute top-0 right-0 w-64 h-64 bg-white/5 rounded-full blur-2xl pointer-events-none" />
                 <div className="absolute -bottom-10 -left-10 w-64 h-64 bg-black/10 rounded-full blur-2xl pointer-events-none" />
                 <h2 className="text-xl md:text-2xl font-black text-white mb-2 relative z-10 flex items-center justify-center gap-2">
                   Still have questions? We're here to help!
                 </h2>
                 <p className="text-white/80 text-sm mb-6 max-w-lg mx-auto relative z-10">
                   If you couldn't find the answer to your question, please don't hesitate to reach out to our school administration.
                 </p>
                 <div className="flex flex-col md:flex-row justify-center gap-4 relative z-10">
                    <a href="tel:+9779709867048" className="flex items-center justify-center gap-2 px-6 py-2.5 rounded-lg border border-white/20 text-white font-bold bg-white/5 hover:bg-white/15 transition-all text-sm shadow-sm hover:scale-102">
                      <Phone className="w-4 h-4 text-emerald-300" /> Call: +977 9709867048, +977 9807790805
                    </a>
                    <a 
                      href={typeof navigator !== 'undefined' && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ? "mailto:academyshikshantar@gmail.com" : "https://mail.google.com/mail/?view=cm&fs=1&to=academyshikshantar@gmail.com"}
                      target={typeof navigator !== 'undefined' && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ? undefined : "_blank"}
                      rel={typeof navigator !== 'undefined' && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ? undefined : "noopener noreferrer"}
                      className="flex items-center justify-center gap-2 px-6 py-2.5 rounded-lg border border-white/20 text-white font-bold bg-white/5 hover:bg-white/15 transition-all text-sm shadow-sm hover:scale-102"
                    >
                      <Mail className="w-4 h-4 text-cyan-300" /> Email School
                    </a>
                    <a href="https://maps.app.goo.gl/Ykri7uu78Y22NVjd6" target="_blank" rel="noopener noreferrer" className="flex items-center justify-center gap-2 px-6 py-2.5 rounded-lg border border-white/20 text-white font-bold bg-white/5 hover:bg-white/15 transition-all text-sm shadow-sm hover:scale-102">
                      <MapPin className="w-4 h-4 text-amber-300" /> Karjanha Municipality, Bastipur-5, Siraha, Nepal
                    </a>
                 </div>
              </div>
            </div>
          </div>
        )}

        {/* ADMIN EDIT MODAL */}
        {isEditing && (
          <div className="fixed inset-0 z-50 bg-black/50 flex flex-col items-center justify-center p-4">
             <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl overflow-hidden flex flex-col h-auto max-h-screen">
                <div className="p-5 border-b border-gray-100 flex justify-between items-center text-primary">
                  <h3 className="font-bold text-gray-900">{editingFaq.id ? 'Edit Question' : 'Add New Question'}</h3>
                  <button onClick={() => setIsEditing(false)} className="text-gray-400 hover:text-gray-900"><Trash2 className="hidden"/><span className="text-xl leading-none">&times;</span></button>
                </div>
                <div className="p-6 overflow-y-auto">
                    <form id="faq-form" onSubmit={handleSaveModal} className="space-y-5">
                       <div>
                         <label className="block text-xs font-bold text-gray-500 uppercase tracking-widest mb-1.5">Category</label>
                         <select 
                           value={editingFaq.category} 
                           onChange={e => setEditingFaq({...editingFaq, category: e.target.value})}
                           className="w-full p-2.5 border border-gray-200 rounded-lg outline-none focus:border-blue-500 font-semibold text-gray-700 bg-white"
                         >
                           {categories.filter(c => c !== 'All').map(c => <option key={c} value={c}>{c}</option>)}
                         </select>
                       </div>
                       <div>
                         <label className="flex justify-between text-xs font-bold text-gray-500 uppercase tracking-widest mb-1.5">
                           <span>Question</span>
                           <span className={editingFaq.question.length > 200 ? 'text-red-500' : 'text-gray-400'}>{editingFaq.question.length}/200</span>
                         </label>
                         <input 
                           type="text" 
                           required 
                           value={editingFaq.question} 
                           onChange={e => setEditingFaq({...editingFaq, question: e.target.value})}
                           className="w-full p-2.5 border border-gray-200 rounded-lg outline-none focus:border-blue-500 font-semibold text-gray-900 bg-white"
                         />
                       </div>
                       <div>
                         <label className="flex justify-between text-xs font-bold text-gray-500 uppercase tracking-widest mb-1.5">
                           <span>Answer</span>
                           <span className={editingFaq.answer.length > 1000 ? 'text-red-500' : 'text-gray-400'}>{editingFaq.answer.length}/1000</span>
                         </label>
                         <div className="border border-gray-200 rounded-lg overflow-hidden focus-within:border-blue-500">
                           <div className="text-primary border-b border-gray-200 p-1 flex gap-1">
                             <button type="button" className="p-1.5 text-gray-500 hover:bg-gray-200 rounded font-serif font-bold px-3">B</button>
                             <button type="button" className="p-1.5 text-gray-500 hover:bg-gray-200 rounded">● List</button>
                           </div>
                           <textarea 
                             required 
                             rows={5}
                             value={editingFaq.answer} 
                             onChange={e => setEditingFaq({...editingFaq, answer: e.target.value})}
                             className="w-full p-3 outline-none text-gray-800 text-sm leading-relaxed block bg-white resize-none"
                           ></textarea>
                         </div>
                       </div>
                       <div>
                         <label className="block text-xs font-bold text-gray-500 uppercase tracking-widest mb-2">Status</label>
                         <div className="flex gap-4">
                            <label className="flex items-center gap-2 cursor-pointer">
                              <input type="radio" checked={editingFaq.published} onChange={() => setEditingFaq({...editingFaq, published: true})} className="w-4 h-4 text-primary" />
                              <span className="font-semibold text-gray-700 text-sm">Published ◉</span>
                            </label>
                            <label className="flex items-center gap-2 cursor-pointer">
                              <input type="radio" checked={!editingFaq.published} onChange={() => setEditingFaq({...editingFaq, published: false})} className="w-4 h-4 text-primary" />
                              <span className="font-semibold text-gray-700 text-sm">Draft ○</span>
                            </label>
                         </div>
                       </div>
                    </form>
                </div>
                <div className="p-5 border-t border-gray-100 flex justify-end gap-3 text-primary">
                   <button type="button" onClick={() => setIsEditing(false)} className="px-5 py-2.5 rounded-lg border border-gray-300 text-gray-700 font-bold hover:bg-white transition-colors">Cancel</button>
                   <button type="submit" form="faq-form" className="px-5 py-2.5 rounded-lg bg-primary text-white font-bold hover:bg-primary-dark transition-colors">Save Question</button>
                </div>
             </div>
          </div>
        )}

      </div>
    </div>
  );
}

