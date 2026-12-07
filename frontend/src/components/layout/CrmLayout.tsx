import {can} from '../../lib/permissions';
import NotificationBell from './NotificationBell';
import { useState, type ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, ChevronDown, ChevronRight, FileText, LayoutDashboard, LogOut, Mail, Menu, Settings, Users, X, Maximize2, UserRound, Wallet, Plus, List, CalendarClock, Cake, SlidersHorizontal } from 'lucide-react';
import { useAuthStore } from '../../store/auth.store';
import api from '../../lib/api';

export function CrmLayout({ children }: { children: ReactNode }) {
  const { user, logout, refreshToken } = useAuthStore();
  const navigate = useNavigate(); const location = useLocation(); const queryClient = useQueryClient();
  const [mobileOpen, setMobileOpen] = useState(false); const [profileOpen, setProfileOpen] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({ CRM: true });
  const owner = ['admin','extra_admin'].includes(user?.role || '');
  const { data: company } = useQuery({ queryKey: ['settings-about-company'], queryFn: async () => (await api.get('/settings/about-company')).data.data, staleTime: 60000 });
  const title = company?.brandName || company?.companyName || 'Lead Management';
  const closeMenu = () => setMobileOpen(false);
  async function signOut() { try { await api.post('/auth/logout', { refreshToken }); } catch { /* Always clear the local session. */ } logout(); queryClient.clear(); navigate('/login', { replace: true }); }
  const linkClass = ({isActive}:{isActive:boolean}) => `flex items-center gap-3 rounded-lg px-3.5 py-2.5 text-sm font-semibold transition-colors ${isActive ? 'bg-blue-50 text-blue-700' : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'}`;
  const group = (name: string, icon: ReactNode, items: {path:string;label:string;icon?:ReactNode;permission?:string}[]) => {
    const active = items.some(item => location.pathname === item.path); const open = expanded[name] ?? active;
    return <div className="pt-1"><button type="button" aria-expanded={open} onClick={() => setExpanded({...expanded,[name]:!open})} className={`flex w-full items-center justify-between rounded-lg px-3.5 py-2.5 text-sm font-semibold ${active?'text-blue-700':'text-slate-600'} hover:bg-slate-50`}><span className="flex items-center gap-3">{icon}{name}</span>{open?<ChevronDown size={14}/>:<ChevronRight size={14}/>}</button>{open && <div className="ml-5 border-l border-slate-200 pl-3 space-y-1 my-1">{items.filter(item=>!item.permission || can(user,item.permission)).map(item=><NavLink key={item.path} to={item.path} onClick={closeMenu} className={linkClass}>{item.icon}{item.label}</NavLink>)}</div>}</div>;
  };
  return <div className="flex h-dvh w-full overflow-hidden bg-[#f8fafc] text-slate-800 antialiased">
    {mobileOpen && <button aria-label="Close navigation" className="fixed inset-0 bg-slate-900/40 z-40 lg:hidden" onClick={closeMenu}/>}
    <aside aria-label="Workspace navigation" className={`fixed inset-y-0 left-0 z-50 flex w-64 shrink-0 flex-col border-r border-slate-200 bg-white shadow-sm transition-transform duration-200 lg:static lg:translate-x-0 ${mobileOpen?'translate-x-0':'-translate-x-full'}`}>
      <div className="h-20 flex shrink-0 items-center gap-3 border-b border-slate-100 px-5">{company?.logoUrl?<img className="h-11 w-11 object-contain" src={company.logoUrl} alt={title}/>:<span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-[#003884] text-xl font-bold">{title[0]}</span>}<div className="min-w-0"><p className="truncate text-base font-extrabold text-[#003884]">{title}</p><p className="truncate text-[11px] text-slate-400">Your business workspace</p></div><button className="lg:hidden ml-auto text-slate-500" aria-label="Close navigation" onClick={closeMenu}><X size={19}/></button></div>
      <nav className="flex-1 overflow-y-auto p-3 space-y-1">
        <NavLink to="/dashboard" className={linkClass} onClick={closeMenu}><LayoutDashboard size={17}/>Dashboard</NavLink>
        {can(user,'leads.view') && group('CRM',<Users size={17}/>,[{path:'/crm/add-lead',label:'Add lead',icon:<Plus size={15}/>,permission:'leads.create'},{path:'/crm/all-leads',label:'All leads',icon:<List size={15}/>},{path:'/crm/today-followup',label:'Today follow-up',icon:<CalendarClock size={15}/>},{path:'/crm/all-followup',label:'All follow-ups',icon:<CalendarClock size={15}/>},{path:'/crm/today-birthday',label:'Today birthdays',icon:<Cake size={15}/>}])}
        {owner && group('Master',<Building2 size={17}/>,[{path:'/master/roles',label:'Roles & permissions'},{path:'/master/branch',label:'Branches'},{path:'/master/form-fields',label:'Form fields'}])}
        {owner && group('Users',<UserRound size={17}/>,[{path:'/admin-users',label:'Team members'},{path:'/admin-users/master',label:'Administrators'}])}
        {owner && <NavLink to="/settings" className={linkClass} onClick={closeMenu}><Settings size={17}/>Settings</NavLink>}
        {owner && <NavLink to="/integrations" className={linkClass} onClick={closeMenu}><Settings size={17}/>Integrations</NavLink>}
        <NavLink to="/profile" className={linkClass} onClick={closeMenu}><UserRound size={17}/>My profile</NavLink>
        {can(user,'mail.manage') && <NavLink to="/digimail" className={linkClass} onClick={closeMenu}><Mail size={17}/>DigiMail</NavLink>}
        {can(user,'quotations.view') && <NavLink to="/quotations" className={linkClass} onClick={closeMenu}><FileText size={17}/>Quotations</NavLink>}
        {can(user,'invoices.view') && <NavLink to="/invoices" className={linkClass} onClick={closeMenu}><Wallet size={17}/>Invoices</NavLink>}
        {can(user,'reports.view') && <NavLink to="/work-report" className={linkClass} onClick={closeMenu}><SlidersHorizontal size={17}/>Work report</NavLink>}
      </nav>
      <div className="border-t border-slate-100 p-4"><p className="text-xs font-semibold text-slate-600 truncate">{user?.name}</p><p className="text-[11px] text-slate-400 mt-1 capitalize">{user?.role?.replaceAll('_',' ')} · {user?.companySlug}</p></div>
    </aside>
    <div className="min-w-0 flex-1 flex flex-col overflow-hidden">
      <header className="h-16 flex shrink-0 items-center justify-between gap-3 px-4 sm:px-6 lg:px-8 no-print"><div className="flex items-center gap-3"><button aria-label="Open navigation" className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 lg:hidden" onClick={()=>setMobileOpen(true)}><Menu size={22}/></button><p className="text-xs text-slate-500 hidden sm:block">Welcome back, <span className="font-semibold text-slate-700">{user?.name?.split(' ')[0]}</span></p></div><div className="flex items-center gap-3"><NotificationBell/><button aria-label="Toggle full screen" onClick={()=>{ if(document.fullscreenElement) void document.exitFullscreen().catch(()=>{}); else void document.documentElement.requestFullscreen().catch(()=>{}); }} className="hidden sm:flex rounded-full p-2.5 text-slate-500 hover:bg-slate-100"><Maximize2 size={17}/></button><div className="relative"><button aria-expanded={profileOpen} aria-label="Account menu" onClick={()=>setProfileOpen(!profileOpen)} className="flex items-center gap-2 rounded-full border border-slate-200 bg-white py-1.5 pl-1.5 pr-3"><span className="flex h-8 w-8 items-center justify-center rounded-full bg-blue-50 font-bold text-[#003884]">{user?.avatarUrl?<img src={user.avatarUrl} alt="" className="h-8 w-8 rounded-full object-cover"/>:user?.name?.[0] || 'U'}</span><span className="text-xs font-semibold max-w-28 truncate">{user?.name}</span><ChevronDown size={13}/></button>{profileOpen && <div className="absolute right-0 top-12 z-30 min-w-48 rounded-xl border border-slate-200 bg-white p-2 shadow-lg"><NavLink to="/profile" className="block px-3 py-2 text-sm rounded-lg hover:bg-slate-50">My profile</NavLink><NavLink to="/change-password" className="block px-3 py-2 text-sm rounded-lg hover:bg-slate-50">Change password</NavLink><button onClick={()=>void signOut()} className="flex items-center gap-2 w-full px-3 py-2 text-sm text-red-600 hover:bg-red-50 rounded-lg"><LogOut size={15}/>Sign out</button></div>}</div></div></header>
      <main id="main-content" className="min-w-0 flex-1 overflow-y-auto overflow-x-hidden px-3 pb-6 pt-1 sm:px-6 lg:px-8">{children}</main>
    </div>
  </div>;
}
