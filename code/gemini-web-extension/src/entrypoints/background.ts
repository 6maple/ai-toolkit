import type { RuntimeMessage } from '@/lib/types';

export default defineBackground(() => {
  browser.action.onClicked.addListener(() => {
    void browser.runtime.openOptionsPage();
  });

  browser.runtime.onMessage.addListener((message: unknown) => {
    if (
      message &&
      typeof message === 'object' &&
      (message as RuntimeMessage).type === 'OPEN_OPTIONS'
    ) {
      void browser.runtime.openOptionsPage();
    }
  });
});
