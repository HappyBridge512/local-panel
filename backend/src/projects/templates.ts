import type { Command } from "./model.ts";
type Template = {
  name: string;
  type: "node" | "python" | "static" | "custom";
  command: Command;
  dependencies: Command | null;
  files: Record<string, string>;
  warning?: string;
};
const py = (args: string[]): Command => ({ executable: "python", args });
const node = (args: string[]): Command => ({ executable: "node", args });
const npm = (args: string[]): Command => ({ executable: "npm", args });
const pkg = (
  name: string,
  dependencies: Record<string, string>,
  scripts: Record<string, string> = { start: "node index.js" },
) =>
  JSON.stringify(
    { name, private: true, type: "module", scripts, dependencies },
    null,
    2,
  ) + "\n";
export const templates: Record<string, Template> = {
  empty: {
    name: "Empty Project",
    type: "custom",
    command: node(["index.js"]),
    dependencies: null,
    files: {
      "README.md":
        "# New project\nAdd your files and configure the executable and arguments before starting.\n",
    },
  },
  node: {
    name: "Node.js",
    type: "node",
    command: node(["index.js"]),
    dependencies: null,
    files: {
      "index.js":
        "import {createServer} from 'node:http';\ncreateServer((req,res)=>res.end('Hello from Termux!')).listen(Number(process.env.PORT || 8000),'0.0.0.0');\n",
      "package.json": pkg("node-project", {}),
    },
  },
  python: {
    name: "Python",
    type: "python",
    command: py(["main.py"]),
    dependencies: null,
    files: {
      "main.py":
        "import time\nprint('Python project started', flush=True)\nwhile True:\n    time.sleep(1)\n",
    },
  },
  fastapi: {
    name: "FastAPI",
    type: "python",
    command: py(["-m", "uvicorn", "main:app", "--host", "0.0.0.0"]),
    dependencies: py(["-m", "pip", "install", "-r", "requirements.txt"]),
    files: {
      "main.py":
        "from fastapi import FastAPI\napp = FastAPI()\n@app.get('/')\ndef root():\n    return {'message': 'Hello from Termux'}\n",
      "requirements.txt": "fastapi\nuvicorn\n",
    },
  },
  flask: {
    name: "Flask",
    type: "python",
    command: py(["-m", "flask", "--app", "main", "run", "--host", "0.0.0.0"]),
    dependencies: py(["-m", "pip", "install", "-r", "requirements.txt"]),
    files: {
      "main.py":
        "from flask import Flask\napp = Flask(__name__)\n@app.get('/')\ndef root():\n    return 'Hello from Termux'\n",
      "requirements.txt": "flask\n",
    },
  },
  django: {
    name: "Django",
    type: "python",
    command: py(["main.py"]),
    dependencies: py(["-m", "pip", "install", "-r", "requirements.txt"]),
    files: {
      "requirements.txt": "django\n",
      "main.py":
        "import os\nfrom django.conf import settings\nfrom django.http import HttpResponse\nfrom django.urls import path\nfrom django.core.management import execute_from_command_line\nsettings.configure(DEBUG=False, SECRET_KEY=os.environ['DJANGO_SECRET_KEY'], ALLOWED_HOSTS=['*'], ROOT_URLCONF=__name__, MIDDLEWARE=[])\nurlpatterns = [path('', lambda request: HttpResponse('Hello from Django'))]\nexecute_from_command_line(['main.py', 'runserver', '0.0.0.0:' + os.getenv('PORT', '8000'), '--noreload'])\n",
      ".env.example": "DJANGO_SECRET_KEY=replace-with-a-random-secret\n",
    },
  },
  express: {
    name: "Express.js",
    type: "node",
    command: node(["index.js"]),
    dependencies: npm(["install"]),
    files: {
      "package.json": pkg("express-project", { express: "^5.1.0" }),
      "index.js":
        "import express from 'express';\nconst app=express();\napp.get('/',(req,res)=>res.json({message:'Hello from Termux'}));\napp.listen(Number(process.env.PORT || 8000),'0.0.0.0');\n",
    },
  },
  react: {
    name: "React",
    type: "node",
    command: npm(["run", "start"]),
    dependencies: npm(["install"]),
    files: {
      "package.json": JSON.stringify(
        {
          name: "react-project",
          private: true,
          type: "module",
          scripts: { start: "vite --host 0.0.0.0", build: "vite build" },
          dependencies: {
            react: "^19.2.0",
            "react-dom": "^19.2.0",
            vite: "^6.4.1",
          },
          overrides: { rollup: "npm:@rollup/wasm-node@4.53.3" },
        },
        null,
        2,
      ),
      "index.html":
        '<div id="root"></div><script type="module" src="/main.jsx"></script>',
      "main.jsx":
        "import React from 'react';\nimport {createRoot} from 'react-dom/client';\ncreateRoot(document.getElementById('root')).render(<h1>Hello from Termux</h1>);\n",
      "vite.config.js":
        "export default {server:{port:Number(process.env.PORT || 8000),strictPort:true}};\n",
    },
  },
  next: {
    name: "Next.js",
    type: "node",
    warning: "nextCompatibility",
    command: npm(["run", "start"]),
    dependencies: npm(["install"]),
    files: {
      "package.json": pkg(
        "next-project",
        { next: "^15.5.0", react: "^19.2.0", "react-dom": "^19.2.0" },
        { start: "next dev --hostname 0.0.0.0", build: "next build" },
      ),
      "app/page.js":
        "export default function Page(){return <h1>Hello from Termux</h1>}\n",
      "app/layout.js":
        "export default function Layout({children}){return <html><body>{children}</body></html>}\n",
    },
  },
  "telegram-node": {
    name: "Telegram Bot — Node.js",
    type: "node",
    command: node(["index.js"]),
    dependencies: null,
    files: {
      "package.json": pkg("telegram-bot", {}),
      ".env.example": "BOT_TOKEN=\n",
      "index.js":
        "const token=process.env.BOT_TOKEN;if(!token)throw new Error('Set BOT_TOKEN');\nlet offset=0;\nwhile(true){try{const r=await fetch('https://api.telegram.org/bot'+token+'/getUpdates?timeout=25&offset='+offset);const j=await r.json();if(!j.ok)throw new Error('Telegram request failed');for(const u of j.result){offset=u.update_id+1;if(u.message?.text)await fetch('https://api.telegram.org/bot'+token+'/sendMessage',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:u.message.chat.id,text:'Hello from Termux!'})});}}catch{console.error('Telegram request failed; retrying');await new Promise(r=>setTimeout(r,5000));}}\n",
    },
  },
  "telegram-python": {
    name: "Telegram Bot — Python",
    type: "python",
    command: py(["main.py"]),
    dependencies: py(["-m", "pip", "install", "-r", "requirements.txt"]),
    files: {
      ".env.example": "BOT_TOKEN=\n",
      "requirements.txt": "python-telegram-bot\n",
      "main.py":
        "import os\nfrom telegram.ext import Application, CommandHandler\nasync def start(update, context):\n    await update.message.reply_text('Hello from Termux!')\napp = Application.builder().token(os.environ['BOT_TOKEN']).build()\napp.add_handler(CommandHandler('start', start))\napp.run_polling()\n",
    },
  },
  static: {
    name: "Static Website",
    type: "static",
    command: node(["server.cjs"]),
    dependencies: null,
    files: {
      "index.html":
        '<!doctype html><html><meta charset="utf-8"><title>My site</title><h1>Hello from Termux</h1></html>\n',
      "server.cjs":
        "const http=require('node:http'),fs=require('node:fs'),path=require('node:path');\nhttp.createServer((req,res)=>{let name;try{name=decodeURIComponent(new URL(req.url,'http://localhost').pathname)}catch{res.writeHead(400).end();return}const root=fs.realpathSync('.');const file=path.resolve('.','.'+(name==='/'?'/index.html':name));try{const real=fs.realpathSync(file);if(!real.startsWith(root+path.sep)||real===__filename||path.relative(root,real).split(path.sep).some(p=>p.startsWith('.'))||!fs.statSync(real).isFile())throw Error();const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.png':'image/png','.svg':'image/svg+xml'};res.setHeader('Content-Type',types[path.extname(real)]||'application/octet-stream');fs.createReadStream(real).pipe(res)}catch{res.writeHead(404).end()}}).listen(Number(process.env.PORT||8000),'0.0.0.0');\n",
    },
  },
};
