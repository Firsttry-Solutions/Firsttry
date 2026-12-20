// S0 probe console (NON-PRODUCTION variants only). A static Custom UI page in the Jira administration area: it can call exactly ONE resolver key, ft_s0Probe_v1, through the Forge bridge (the request is authenticated by the platform and
// authorised server-side as a Jira administrator by the shared guard). It holds no credential, opens no socket, and shows only the sanitised result returned by the resolver. Fields are fixture ALIASES and numbers, never account ids.
import { invoke } from '@forge/bridge';
const $ = (id) => document.getElementById(id);
const parse = (id) => { const t = $(id).value.trim(); return t ? JSON.parse(t) : undefined; };
$('run').addEventListener('click', async () => {
  $('out').textContent = 'running…';
  try {
    const payload = { probeId: $('probeId').value.trim(), principal: $('principal').value, ...(parse('params') !== undefined ? { params: parse('params') } : {}), ...(parse('expected') !== undefined ? { expected: parse('expected') } : {}) };
    const size = $('pageSize').value.trim(); if (size) payload.pageSize = Number(size);
    $('out').textContent = JSON.stringify(await invoke('ft_s0Probe_v1', payload), null, 2);
  } catch (e) { $('out').textContent = 'The request could not be made (check the JSON fields).'; }
});
