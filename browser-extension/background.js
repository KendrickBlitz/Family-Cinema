chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type !== 'UPDATE_STREAM_RULE' || !msg.url) return;
  try {
    const targetHost = new URL(msg.url).hostname;
    const reqHeaders = [];
    if (msg.referer) {
      reqHeaders.push({ header: 'Referer', operation: 'set', value: msg.referer });
      reqHeaders.push({
        header: 'Origin',
        operation: 'set',
        value: new URL(msg.referer).origin,
      });
    }

    const rule = {
      id: 9001,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        ...(reqHeaders.length > 0 ? { requestHeaders: reqHeaders } : {}),
        responseHeaders: [
          { header: 'Access-Control-Allow-Origin', operation: 'set', value: '*' },
        ],
      },
      condition: {
        urlFilter: `||${targetHost}`,
        resourceTypes: ['xmlhttprequest', 'media', 'other'],
      },
    };

    chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [9001],
      addRules: [rule],
    });
  } catch (err) {
    console.warn('SyncStage Companion rule update failed:', err);
  }
});
