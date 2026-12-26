import http from 'node:http';
import { readFile } from 'node:fs/promises';

const model = 'qwen2.5:1.5b';
const server = http.createServer(async (req, res) => {
  try {
    if (req.url === '/' && req.method === 'GET') {
      res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
      res.end(await readFile(new URL('./index.html', import.meta.url)));
      return;
    }
    if (req.method === 'GET' && ['/nova.js','/nova.css'].includes(req.url)) {
      res.writeHead(200, {'Content-Type':req.url.endsWith('.js')?'text/javascript; charset=utf-8':'text/css; charset=utf-8'});
      res.end(await readFile(new URL('.'+req.url,import.meta.url))); return;
    }
    if (req.url === '/chat' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 32000) { res.writeHead(413).end(); return; }
      }
      const {messages} = JSON.parse(body);
      if (!Array.isArray(messages)) { res.writeHead(400).end(); return; }
      const response = await fetch('http://127.0.0.1:11434/api/chat', {
        method: 'POST', headers: {'Content-Type':'application/json'},
        body: JSON.stringify({model, stream:false, messages:[
          {role:'system', content:'შენ ხარ სახლის სასარგებლო ასისტენტი აურა. უპასუხე მოკლედ მომხმარებლის ენაზე. არ თქვა რომ მოწყობილობა მართე, თუ ამის შესაძლებლობა არ გაქვს.'},
          ...messages.slice(-12).filter(m => ['user','assistant'].includes(m.role) && typeof m.content === 'string')
        ]})
      });
      if (!response.ok) throw new Error('LLM unavailable');
      const data = await response.json();
      res.writeHead(200, {'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify({text:data.message?.content || ''}));
      return;
    }
    res.writeHead(404).end();
  } catch {
    res.writeHead(503, {'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify({error:'Ollama ვერ პასუხობს'}));
  }
});
server.listen(4175, '127.0.0.1', () => console.log('Aura preview http://127.0.0.1:4175'));
