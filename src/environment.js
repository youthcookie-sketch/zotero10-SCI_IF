/* First-use setup. Downloads only after an explicit user confirmation. */
(() => {
  const {Subprocess}=ChromeUtils.importESModule('resource://gre/modules/Subprocess.sys.mjs');
  const {setTimeout,clearTimeout}=ChromeUtils.importESModule('resource://gre/modules/Timer.sys.mjs');
  const run=async(command,args)=>{
    const p=await Subprocess.call({command,arguments:args,stderr:'pipe'});
    const drain=async s=>{let out='',c;while((c=await s.readString()))out=(out+c).slice(-12000);return out;};
    const timer=setTimeout(()=>p.kill(),180000);
    let out,err,status;
    try{[out,err,status]=await Promise.all([drain(p.stdout),drain(p.stderr),p.wait()]);}finally{clearTimeout(timer);}
    if(status.exitCode)throw new Error(err||out||'进程退出：'+status.exitCode);
    return out.trim();
  };
  JM.checkEnvironment=async(win,status)=>{
    if(JM.busy)throw new Error('任务进行中');
    status('正在检查 Python 和 Excel 读取环境…');
    let python=JM.config.python;
    const probe=async path=>JSON.parse(await run(path,['-I','-c','import sys,json; print(json.dumps({"path":sys.executable,"version":list(sys.version_info[:2])}))']));
    let found=null;
    if(python)try{found=await probe(python);}catch(_){}
    if(!found){
      for(const name of ['python.exe','python3.exe','py.exe']){
        try{const path=await Subprocess.pathSearch(name);found=await probe(path);if(found)break;}catch(_){}
      }
    }
    if(!found){
      if(!win.confirm('没有检测到可用的 Python。是否通过 Windows winget 下载并安装 Python 3.12（当前用户）？安装过程需要联网，可能出现系统提示。'))throw new Error('尚未安装 Python；可在设置中手动选择。');
      status('正在通过 winget 安装 Python，请等待安装完成…');
      const winget=await Subprocess.pathSearch('winget.exe');
      await run(winget,['install','--id','Python.Python.3.12','--exact','--source','winget','--scope','user','--accept-source-agreements','--accept-package-agreements','--disable-interactivity']);
      const local=Services.dirsvc.get('LocalAppData',Components.interfaces.nsIFile).path;
      found=await probe(PathUtils.join(local,'Programs','Python','Python312','python.exe'));
    }
    if(found.version[0]!==3||found.version[1]<9)throw new Error('需要 Python 3.9 或更高版本，请选择较新的 Python。');
    JM.config.python=found.path;

    try{await run(found.path,['-I','-c','import openpyxl']);}
    catch(_){
      if(!win.confirm('所选 Python 缺少或无法加载 openpyxl，不能读取 Excel。是否从 PyPI 自动下载 openpyxl 及其依赖，安装到此 Python 环境？\n'+found.path))throw new Error('设置已记住，但缺少 openpyxl；再次检查环境即可继续安装。');
      status('正在安装 openpyxl 及其依赖…');
      try{await run(found.path,['-m','pip','--version']);}catch(_){await run(found.path,['-m','ensurepip','--upgrade']);}
      await run(found.path,['-m','pip','--isolated','--disable-pip-version-check','install','openpyxl==3.1.5','--index-url','https://pypi.org/simple','--timeout','20','--retries','1','--no-input','--keyring-provider','disabled']);
      await run(found.path,['-I','-c','import openpyxl']);
    }
    return found.path;
  };
})();
