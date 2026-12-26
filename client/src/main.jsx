import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { io } from 'socket.io-client';

async function api(path, body) {
  const res = await fetch(path, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) throw new Error(data?.error || res.statusText);
  return data;
}

function App() {
  const [org, setOrg] = useState(null);
  const [orgs, setOrgs] = useState(null);
  const [rows, setRows] = useState([]);
  const [note, setNote] = useState('');
  const base = org && `/api/orgs/${org.org_id}`;
  const load = () => base && api(`${base}/deliveries`).then(setRows).catch((e) => setNote(e.message));

  useEffect(() => { api('/api/me').then((list) => { setOrgs(list); setOrg(list[0]); }).catch(() => setOrgs([])); }, []);
  useEffect(() => {
    if (!base) return;
    load();
    const socket = io();
    socket.on('delivery', load);
    return () => socket.close();
  }, [base]);

  const run = (path, body) => api(base + path, body)
    .then((d) => { setNote(d ? `Copy now, shown once: ${d.secret || d.apiKey}` : 'Done'); load(); })
    .catch((e) => setNote(e.message));

  if (!orgs) return <p>Loading...</p>;
  if (!org) return <a href="/auth/google">Sign in with Google</a>;
  const canEdit = org.role !== 'viewer';
  return (
    <main style={{ fontFamily: 'system-ui', maxWidth: 900, margin: 'auto' }}>
      <h1>HookRelay</h1>
      <select value={org.org_id} onChange={(e) => setOrg(orgs.find((o) => o.org_id === +e.target.value))}>
        {orgs.map((o) => <option key={o.org_id} value={o.org_id}>{o.name} ({o.role})</option>)}
      </select>{' '}
      {canEdit && <button onClick={() => { const url = prompt('Endpoint URL'); if (url) run('/endpoints', { url }); }}>Add endpoint</button>}{' '}
      {org.role === 'admin' && <>
        <button onClick={() => run('/api-keys', {})}>New API key</button>{' '}
        <button onClick={() => { const email = prompt('Member email'); const role = prompt('admin, developer or viewer'); if (email && role) run('/members', { email, role }); }}>Set member role</button>
      </>}
      <p>{note}</p>
      <table width="100%" cellPadding="6">
        <thead><tr align="left"><th>Event</th><th>Endpoint</th><th>Status</th><th>Tries</th><th>Code</th><th /></tr></thead>
        <tbody>{rows.map((d) => (
          <tr key={d.id}><td>{d.type}</td><td>{d.url}</td><td>{d.status}</td><td>{d.attempts}</td><td>{d.response_code ?? '-'}</td>
            <td>{canEdit && d.status === 'dead' && <button onClick={() => run(`/deliveries/${d.id}/replay`, {})}>Replay</button>}</td></tr>
        ))}</tbody>
      </table>
    </main>
  );
}
createRoot(document.getElementById('root')).render(<App />);
