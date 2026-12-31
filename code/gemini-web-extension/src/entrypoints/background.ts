import type { LocalSkill, LocalSkillsResponse, RuntimeMessage } from '@/lib/types';

const LOCAL_SKILLS_URL = 'http://127.0.0.1:38475/local-skills';

async function fetchLocalSkills(): Promise<LocalSkillsResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const res = await fetch(LOCAL_SKILLS_URL, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, skills: [], error: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as {
      ok?: boolean;
      skills?: unknown;
    };
    if (!Array.isArray(data.skills)) {
      return { ok: false, skills: [], error: 'Invalid response' };
    }
    const skills: LocalSkill[] = [];
    for (const entry of data.skills) {
      if (!entry || typeof entry !== 'object') continue;
      const item = entry as Record<string, unknown>;
      const name = typeof item.name === 'string' ? item.name.trim() : '';
      const skillPath = typeof item.path === 'string' ? item.path.trim() : '';
      const description =
        typeof item.description === 'string' ? item.description.trim() : '';
      if (!name || !skillPath) continue;
      skills.push({ name, description, path: skillPath });
    }
    return { ok: true, skills };
  } catch (err) {
    return {
      ok: false,
      skills: [],
      error: err instanceof Error ? err.message : 'Unavailable',
    };
  } finally {
    clearTimeout(timer);
  }
}

export default defineBackground(() => {
  browser.action.onClicked.addListener(() => {
    void browser.runtime.openOptionsPage();
  });

  browser.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') return;
    const msg = message as RuntimeMessage;
    if (msg.type === 'OPEN_OPTIONS') {
      void browser.runtime.openOptionsPage();
      return;
    }
    if (msg.type === 'FETCH_LOCAL_SKILLS') {
      void fetchLocalSkills().then((result) => sendResponse(result));
      return true;
    }
  });
});