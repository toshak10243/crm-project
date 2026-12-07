import {useEffect} from 'react';
import {useQuery} from '@tanstack/react-query';
import {useAuthStore} from '../store/auth.store';
import api from '../lib/api';
export default function PermissionSync(){const user=useAuthStore(state=>state.user);const token=useAuthStore(state=>state.accessToken);const platform=useAuthStore(state=>state.isSuperAdmin);const {data}=useQuery<{id:string;role:string;permissions:string[];scope:string}>({queryKey:['current-permissions',user?.id],queryFn:async()=>(await api.get('/auth/me')).data.data,enabled:!!token&&!platform,refetchInterval:30000});useEffect(()=>{const current=useAuthStore.getState().user;if(data&&current?.id===data.id&&(JSON.stringify(current.permissions)!==JSON.stringify(data.permissions)||current.scope!==data.scope)){useAuthStore.getState().setUser({...current,role:data.role,permissions:data.permissions,scope:data.scope});}},[data]);return null;}
