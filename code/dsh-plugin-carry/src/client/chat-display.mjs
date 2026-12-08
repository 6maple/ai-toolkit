// 这是本机界面偏好。每个会话只保存被清空显示的 Carry 命令 ID。
const prefix = 'dsh-plugin-carry:cleared-display:';
const empty = new Set();

function parse(value) {
  try {
    const ids = JSON.parse(value ?? '[]');
    return Array.isArray(ids) ? new Set(ids.filter(id => typeof id === 'string')) : empty;
  } catch {
    return empty;
  }
}

export function createChatDisplay(window) {
  const sessions = new Map();

  function forSession(id) {
    const existing = sessions.get(id);
    if (existing) return existing;
    const key = prefix + id;
    const listeners = new Set();
    let cleared = empty;
    try { cleared = parse(window.localStorage.getItem(key)); } catch { /* 浏览照常可用。 */ }
    function publish(next) {
      cleared = next;
      for (const listener of listeners) listener();
    }
    const display = {
      getSnapshot: () => cleared,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      applyRemote: value => publish(parse(value)),
      set(ids, hidden) {
        const storage = window.localStorage;
        const next = parse(storage.getItem(key));
        const changed = new Set(next);
        for (const id of ids) {
          if (hidden) changed.add(id);
          else changed.delete(id);
        }
        if (changed.size) storage.setItem(key, JSON.stringify([...changed]));
        else storage.removeItem(key);
        publish(changed);
      },
    };
    sessions.set(id, display);
    return display;
  }

  function onStorage(event) {
    if (event.key?.startsWith(prefix)) sessions.get(event.key.slice(prefix.length))?.applyRemote(event.newValue);
    if (event.key === null) {
      for (const display of sessions.values()) display.applyRemote(null);
    }
  }

  window.addEventListener('storage', onStorage);
  return { forSession, dispose: () => window.removeEventListener('storage', onStorage) };
}
