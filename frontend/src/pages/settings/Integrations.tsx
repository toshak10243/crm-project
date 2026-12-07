import { CrmLayout } from '../../components/layout/CrmLayout';
import IntegrationsPanel from '../../components/settings/IntegrationsPanel';
export default function Integrations(){return <CrmLayout><div className="mx-auto max-w-5xl py-5"><h1 className="text-2xl font-bold mb-2">Integrations</h1><p className="text-sm text-slate-500 mb-6">Connect your workspace's email, Meta and AiSensy accounts.</p><IntegrationsPanel/></div></CrmLayout>;}
