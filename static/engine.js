// Hidden frame the extension puts inside the meeting page. Its only job: accept the page's
// MessagePort once, start the tracking worker (which can't run in Teams' locked-down page) and
// hand the port straight to it. It never touches the camera itself.
let taken = false;
addEventListener('message', (e) => {
  if (taken || e.source !== parent || e.data?.visionJutsu !== 'connect' || !e.ports[0]) return;
  taken = true;
  const worker = new Worker('worker.js');
  worker.postMessage({ type: 'port' }, [e.ports[0]]);
});
