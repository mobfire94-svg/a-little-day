// This worker only handles the tab's temporary media URL. Nothing is written to Cache Storage.
const scopeURL = new URL(self.registration.scope);
const mediaPath = scopeURL.pathname + 'private-audio/';
const tracks = new Map();

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('message', event => {
  const message = event.data || {};
  if (message.type !== 'track' || !/^[0-9a-f]{40}$/.test(message.id) ||
      !(message.blob instanceof Blob) || !message.blob.size) return;
  tracks.set(message.id, {blob: message.blob, owner: event.source.id});
  event.ports[0]?.postMessage(true);
  event.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(clients => {
    const active = new Set(clients.map(client => client.id));
    for (const [id, track] of tracks) if (!active.has(track.owner)) tracks.delete(id);
  }));
});

async function findTrack(id) {
  if (tracks.has(id)) return tracks.get(id).blob;
  // A browser can suspend a worker between seeks. Its controlling tab retains the recording.
  const clients = await self.clients.matchAll({type:'window',includeUncontrolled:true});
  if (!clients.length) return null;
  const replies = clients.map(client => new Promise((resolve,reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {channel.port1.close();reject();},2000);
    channel.port1.onmessage = e => {
      clearTimeout(timer);channel.port1.close();
      if (!(e.data instanceof Blob)) return reject();
      tracks.set(id,{blob:e.data,owner:client.id});resolve(e.data);
    };
    client.postMessage({type:'restore-track',id},[channel.port2]);
  }));
  return Promise.any(replies).catch(()=>null);
}
async function serve(request,id) {
  const blob=await findTrack(id);
  if(!blob) return new Response(null,{status:404});
  const size=blob.size, headers={'Accept-Ranges':'bytes','Content-Type':'audio/mpeg','Cache-Control':'private, no-store'};
  const range=request.headers.get('Range');
  let from=0,to=size-1,status=200;
  if(range){
    const m=/^bytes=(\d*)-(\d*)$/.exec(range);
    if(!m || (!m[1] && !m[2])) return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+size}});
    if(m[1]){from=Number(m[1]);if(m[2])to=Math.min(to,Number(m[2]));}
    else from=Math.max(0,size-Number(m[2]));
    if(from>to)return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+size}});
    headers['Content-Range']='bytes '+from+'-'+to+'/'+size;
    status=206;
  }
  headers['Content-Length']=String(to-from+1);
  return new Response(request.method==='HEAD'?null:blob.slice(from,to+1,'audio/mpeg'),{status,headers});
}
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url);
  if(url.origin!==scopeURL.origin || !url.pathname.startsWith(mediaPath) || !['GET','HEAD'].includes(event.request.method))return;
  const match=/^([0-9a-f]{40})\.mp3$/.exec(url.pathname.slice(mediaPath.length));
  if(match) event.respondWith(serve(event.request,match[1]));
});
