window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  if (event.data?.type === 'SYNCSTAGE_SET_REFERER') {
    chrome.runtime.sendMessage({
      type: 'UPDATE_STREAM_RULE',
      url: event.data.url,
      referer: event.data.referer,
    });
  }
});
