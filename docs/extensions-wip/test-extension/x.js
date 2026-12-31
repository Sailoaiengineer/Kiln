const v=require('vscode'),fs=require('fs'),path=require('path');
exports.activate=(c)=>{const root=v.workspace.workspaceFolders[0].uri.fsPath;
c.subscriptions.push(v.commands.registerCommand('hello.write',()=>{fs.writeFileSync(path.join(root,'from-ext.txt'),'made by extension');v.window.showInformationMessage('Hello wrote a file')}),
v.window.registerWebviewViewProvider('helloView',{resolveWebviewView(w){w.webview.options={enableScripts:true};w.webview.html='<body><h1>WEBVIEW OK</h1></body>'}}),
v.window.registerUriHandler({handleUri:(u)=>{fs.writeFileSync(path.join(root,'uri.txt'),u.query+' '+v.env.uriScheme)}}),v.languages.registerHoverProvider('*',{provideHover:()=>new v.Hover('hover ok')}));
const d=v.languages.createDiagnosticCollection('hello');const f=(x)=>{if(x.uri.scheme==='file'||x.uri.scheme==='vscode-remote')d.set(x.uri,x.getText().includes('BAD')?[new v.Diagnostic(new v.Range(0,0,0,3),'bad word')]:[])};
v.workspace.textDocuments.forEach(f);v.workspace.onDidOpenTextDocument(f);v.workspace.onDidChangeTextDocument(e=>f(e.document));
c.secrets.get('k').then(x=>{fs.writeFileSync(path.join(root,'secret.txt'),String(x));return c.secrets.store('k','kept')});const s=v.window.createStatusBarItem();s.text='HELLO-STATUS';s.show();}
