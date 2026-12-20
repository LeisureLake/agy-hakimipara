using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.MemoryMappedFiles;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using Map = System.Collections.Generic.Dictionary<string, object>;

// Account selection is read from stdin. Paths and credentials are never accepted from the UI.
internal static class Panel {
    static readonly string Home = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".."));
    static readonly string HostConfig = Path.GetFullPath(Path.Combine(Home, "..", "..", "..", ".gemini", "agy-hakimipara", "config.json"));
    static readonly string LastAccount=Path.Combine(Home,"last-account.txt");
    static readonly string Accounts=Path.Combine(Home,"accounts");
    const string ReverseUrl="ws://127.0.0.1:3120/onebot/v11/ws";
    static readonly string Bin = Path.Combine(Home,"v4.18.42");
    const string OldName = "启动 NapCat 小号";
    const string OldHash = "00632A5DC04BB03099CA36722E93753554FDDA3A103FFC078D04659D0539810F";
    const string Guard = @"Local\HakimiNapCat41842";
    static readonly SecurityIdentifier Owner = WindowsIdentity.GetCurrent().User;
    static readonly string Channel = Guard + ".Panel." + Owner.Value;
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static string account="", folder="", config="", codePath="", masked="", requested="";
    static string Phase="starting", Session=Guid.NewGuid().ToString("N"), Detail="";
    static long initialStamp, currentStamp;
    static bool ready, linkedOnce;
    static volatile bool scanned, duplicate, reported;
    static DateTime began;
    static Process child;
    static MemoryMappedViewAccessor view;
    static EventWaitHandle stop;
    static bool IsLink(string file) { return (File.GetAttributes(file) & FileAttributes.ReparsePoint)!=0; }
    static string Sha(string file) {
        using(var f=File.OpenRead(file))using(var h=SHA256.Create())
            return BitConverter.ToString(h.ComputeHash(f)).Replace("-","");
    }
    static bool Valid(string id){return id!=null&&Regex.IsMatch(id,@"\A[1-9][0-9]{4,11}\z");}
    static bool CanChoose(){
        return Directory.Exists(Bin)&&!IsLink(Bin)&&!IsLink(Home)
            &&File.Exists(Path.Combine(Bin,"node.exe"))&&!IsLink(Path.Combine(Bin,"node.exe"))
            &&File.Exists(Path.Combine(Bin,"index.js"))&&!IsLink(Path.Combine(Bin,"index.js"))
            &&File.Exists(HostConfig)&&!IsLink(HostConfig);
    }
    static void SetAccount(string id){
        account=id;
        masked=Valid(id)?"•••• "+id.Substring(id.Length-4):"";
    }
    static string SafeDir(string d){
        Directory.CreateDirectory(d);
        if(IsLink(d))throw new InvalidDataException();
        return d;
    }
    static bool ChooseFolder(bool create){
        if(!Valid(account))return false;
        if(create)SafeDir(Accounts);
        if(!Directory.Exists(Accounts)||IsLink(Accounts))return false;
        var candidates=Directory.GetDirectories(Accounts,account+"*")
            .Where(p=>Regex.IsMatch(Path.GetFileName(p),@"\A"+account+@"(-[0-9]+)?\z")&&!IsLink(p)
                &&Directory.Exists(Path.Combine(p,"config"))&&!IsLink(Path.Combine(p,"config"))
                &&File.Exists(Path.Combine(p,"config","onebot11_"+account+".json"))
                &&Directory.GetFiles(Path.Combine(p,"config"),"onebot11_*.json").Length==1).ToArray();
        if(candidates.Length>1)return false;
        if(candidates.Length==0){
            if(!create)return false;
            folder=Path.Combine(Accounts,account);
            for(int i=1;Directory.Exists(folder);i++){
                if(i>100)throw new InvalidDataException();
                folder=Path.Combine(Accounts,account+"-"+i);
            }
            SafeDir(folder);
        }else folder=candidates[0];
        config=Path.Combine(folder,"config");
        codePath=Path.Combine(folder,"cache","qrcode.png");
        if(create){SafeDir(config);SafeDir(Path.Combine(folder,"qq-data"));SafeDir(Path.Combine(folder,"cache"));}
        if(!Directory.Exists(Path.Combine(folder,"qq-data"))||IsLink(config)||IsLink(Path.Combine(folder,"qq-data"))||IsLink(Bin)
           ||(Directory.Exists(Path.Combine(folder,"cache"))&&IsLink(Path.Combine(folder,"cache")))) return false;
        if(!File.Exists(Path.Combine(Bin,"node.exe"))||!File.Exists(Path.Combine(Bin,"index.js")))return false;
        return true;
    }
    static bool Profile(){
        if(!File.Exists(LastAccount)||IsLink(LastAccount)||new FileInfo(LastAccount).Length>64)return false;
        string id=File.ReadAllText(LastAccount).Trim();
        if(!Valid(id))return false;
        SetAccount(id);
        return ChooseFolder(false);
    }
    static Map ReadConfig(string file){
        if(IsLink(file)||new FileInfo(file).Length>4*1024*1024)throw new InvalidDataException();
        return Json.Deserialize<Map>(File.ReadAllText(file));
    }
    static void Save(string file,string content){
        if(File.Exists(file)&&IsLink(file))throw new InvalidDataException();
        string tmp=file+"."+Guid.NewGuid().ToString("N")+".tmp";
        try{
            File.WriteAllText(tmp,content,new UTF8Encoding(false));
            if(File.Exists(file))File.Replace(tmp,file,null);else File.Move(tmp,file);
        }finally{if(File.Exists(tmp))File.Delete(tmp);}
    }
    static string RandomKey(){
        byte[] b=new byte[24];
        using(var rng=RandomNumberGenerator.Create())rng.GetBytes(b);
        return BitConverter.ToString(b).Replace("-","").ToLowerInvariant();
    }
    static object Routes(string token){
        object[] empty=new object[0];
        object[] clients=token==null?empty:new object[]{new {
            name="HakimiLocal",enable=true,url=ReverseUrl,token=token,messagePostFormat="array",
            reportSelfMessage=false,reconnectInterval=5000,heartInterval=30000,debug=false,verifyCertificate=true
        }};
        return new {network=new {httpServers=empty,httpSseServers=empty,httpClients=empty,websocketServers=empty,
            websocketClients=clients,plugins=empty},musicSignUrl="",enableLocalFile2Url=false,parseMultMsg=false,
            imageDownloadProxy="",timeout=new {baseTimeout=10000,uploadSpeedKBps=256,downloadSpeedKBps=256,maxTimeout=1800000}};
    }
    static string HostToken(){
        var host=ReadConfig(HostConfig);
        if(host.ContainsKey("ownerQQ")&&Convert.ToString(host["ownerQQ"]).Trim()==account)
            throw new ArgumentException("不能使用主人账号，请换一个 QQ 号。");
        var ob=(Map)host["onebot"];
        if(Convert.ToInt32(host["consolePort"])!=3120||!Equals(ob["mode"],"ws-reverse")
            ||!Equals(ob["reversePath"],"/onebot/v11/ws")||String.IsNullOrWhiteSpace(ob["accessToken"] as string))
            throw new InvalidDataException();
        return (string)ob["accessToken"];
    }
    static void Configure(string token){
        if(!ChooseFolder(true)||WrongProfile())throw new InvalidDataException();
        string web=Path.Combine(config,"webui.json"),fallback=Path.Combine(config,"onebot11.json");
        string specific=Path.Combine(config,"onebot11_"+account+".json");
        var ui=File.Exists(web)?ReadConfig(web):new Map();
        if(!ui.ContainsKey("token")||Convert.ToString(ui["token"]).Length<16)ui["token"]=RandomKey();
        ui["host"]="127.0.0.1";ui["port"]=6099;ui["autoLoginAccount"]="";ui["enableXForwardedFor"]=false;
        ui["ipWhitelist"]=new[]{"127.0.0.1"};ui["accessControlMode"]="whitelist";
        if(File.Exists(specific)){
            var old=ReadConfig(specific);
            var links=(System.Collections.IList)((Map)old["network"])["websocketClients"];
            if(links.Count!=1||!Equals(((Map)links[0])["url"],ReverseUrl))throw new InvalidDataException();
            var link=(Map)links[0];
            if(!Equals(link["token"],token)||!Equals(link["enable"],true)){
                link["token"]=token;link["enable"]=true;Save(specific,Json.Serialize(old));
            }
        }else Save(specific,Json.Serialize(Routes(token)));
        Save(web,Json.Serialize(ui));
        // Never give an unrecognized account the selected account's connection.
        Save(fallback,Json.Serialize(Routes(null)));
        if(!RouteReady())throw new InvalidDataException();
    }
    static string FolderKey(string dir,string session){
        using(var sha=SHA256.Create())return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(session+Path.GetFileName(dir))));
    }
    static bool FindPictureFolder(string key,string session){
        if(String.IsNullOrEmpty(key))return ready; // An already running 1.0 helper.
        if(!Directory.Exists(Accounts)||IsLink(Accounts))return false;
        foreach(var d in Directory.EnumerateDirectories(Accounts)){
            if(!Regex.IsMatch(Path.GetFileName(d),@"\A[1-9][0-9]{4,11}(-[0-9]+)?\z")||IsLink(d)||FolderKey(d,session)!=key)continue;
            codePath=Path.Combine(d,"cache","qrcode.png");
            return true;
        }
        return false;
    }
    static bool WrongProfile() {
        return Directory.GetFiles(config,"onebot11_*.json").Any(f=>Path.GetFileName(f)!="onebot11_"+account+".json");
    }
    static bool RouteReady() {
        // Use the existing, account-specific OneBot client without writing configuration.
        if(WrongProfile())return false;
        string f=Path.Combine(config,"onebot11_"+account+".json");
        if(IsLink(f))return false;
        var route=(Map)Json.Deserialize<Map>(File.ReadAllText(f))["network"];
        var clients=(System.Collections.IList)route["websocketClients"];
        if(clients.Count!=1)return false;
        var ws=(Map)clients[0];
        return Equals(ws["enable"],true)&&Equals(ws["url"],"ws://127.0.0.1:3120/onebot/v11/ws")
            && !String.IsNullOrWhiteSpace(ws["token"] as string);
    }
    [DllImport("user32.dll")]static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")]static extern bool ShowWindowAsync(IntPtr h,int mode);
    [DllImport("user32.dll")]static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("iphlpapi.dll")]static extern uint GetExtendedTcpTable(IntPtr p,ref int size,bool sort,int af,int kind,uint reserved);
    // IPv4 TCP_TABLE_OWNER_PID_ALL. Require an established local connection owned by this NapCat build.
    static bool Connected() {
        int size=0;
        GetExtendedTcpTable(IntPtr.Zero,ref size,false,2,5,0);
        if(size<4||size>32*1024*1024)return false;
        var table=Marshal.AllocHGlobal(size);
        try {
            if(GetExtendedTcpTable(table,ref size,false,2,5,0)!=0)return false;
            int n=Marshal.ReadInt32(table);
            for(int i=0;i<n && i<(size-4)/24;i++){
                int off=4+i*24;
                if(Marshal.ReadInt32(table,off)!=5||Marshal.ReadInt32(table,off+12)!=0x0100007f||
                   (Marshal.ReadByte(table,off+16)*256+Marshal.ReadByte(table,off+17))!=3120)continue;
                try{
                    using(var p=Process.GetProcessById(Marshal.ReadInt32(table,off+20))){
                        if(String.Equals(p.MainModule.FileName,Path.Combine(Bin,"node.exe"),StringComparison.OrdinalIgnoreCase))return true;
                    }
                }catch{}
            }
        }finally{ Marshal.FreeHGlobal(table); }
        return false;
    }
    static bool Listening(int port) {
        return IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners().Any(ep=>ep.Port==port);
    }
    static Map State(string mode,string stage,string msg) {
        return new Map{{"mode",mode},{"stage",stage},{"masked",masked},{"minimized",false},
            {"ready",ready},{"session",""},{"detail",msg}};
    }
    static Map External(string action) {
        foreach(var p in Process.GetProcessesByName(OldName)){
            using(p){
                try{
                    if(p.SessionId!=Process.GetCurrentProcess().SessionId||p.MainWindowHandle==IntPtr.Zero||
                         !p.MainWindowTitle.Contains("哈基米小号接入")||Sha(p.MainModule.FileName)!=OldHash)continue;
                    IntPtr hwnd=p.MainWindowHandle;
                    if(action=="show"){ ShowWindowAsync(hwnd,9);SetForegroundWindow(hwnd); }
                    if(action=="minimize")ShowWindowAsync(hwnd,6);
                    if(action=="minimize"||action=="show")Thread.Sleep(120);
                    var r=State("legacy",Connected()?"connected":"idle","");
                    r["minimized"]=IsIconic(hwnd);
                    return r;
                }catch{}
            }
        }
        if(Listening(6099)||Connected()||Locked())return State("idle","busy","已有 NapCat 实例运行，请先检查原来的助手。");
        bool available=CanChoose();
        var idle=available?State("idle","idle",""):State("idle","unavailable","请检查本机 NapCat 和哈基米配置。");
        idle["canChoose"]=available;
        return idle;
    }
    static bool Locked(){
        Mutex m;
        if(!Mutex.TryOpenExisting(Guard,out m))return false;
        m.Dispose();return true;
    }
    static long Stamp(){
        if(!File.Exists(codePath)||IsLink(Path.GetDirectoryName(codePath))||IsLink(codePath))return 0;
        return File.GetLastWriteTimeUtc(codePath).Ticks;
    }
    static bool Fresh(long stamp,long start,long now){
        return stamp>start && stamp<=now && now-stamp<TimeSpan.FromSeconds(100).Ticks;
    }
    static string Picture(long stamp) {
        if(!Fresh(stamp,0,DateTime.UtcNow.Ticks)||Stamp()!=stamp)return null;
        using(var stream=new FileStream(codePath,FileMode.Open,FileAccess.Read,FileShare.Read)){
            if(stream.Length<60||stream.Length>128*1024)return null;
            using(var reader=new BinaryReader(stream)){
                byte[] png=reader.ReadBytes((int)stream.Length);
                if(!png.Take(8).SequenceEqual(new byte[]{137,80,78,71,13,10,26,10})||
                   !png.Skip(png.Length-8).Take(4).SequenceEqual(Encoding.ASCII.GetBytes("IEND")))return null;
                return "data:image/png;base64,"+Convert.ToBase64String(png);
            }
        }
    }
    // The per-user, session-local shared view holds only stage flags and time, never image bytes.
    static void Publish() {
        var s=State("panel",Phase,Detail);
        s["session"]=Session;
        s["stamp"]=Phase=="qr"?currentStamp.ToString():"0";
        if(Phase=="qr")s["target"]=FolderKey(folder,Session);
        var data=Encoding.UTF8.GetBytes(Json.Serialize(s));
        int seq=view.ReadInt32(0);
        view.Write(0,seq+1);Thread.MemoryBarrier();
        view.Write(4,data.Length);
        view.WriteArray<byte>(8,data,0,data.Length);
        Thread.MemoryBarrier();view.Write(0,seq+2);
    }
    static Map Snapshot(string action,string key) {
        try{
            using(var mm=MemoryMappedFile.OpenExisting(Channel,MemoryMappedFileRights.Read))
            using(var v=mm.CreateViewAccessor(0,4096,MemoryMappedFileAccess.Read)){
                for(int i=0;i<6;i++){
                    int n=v.ReadInt32(0),len=v.ReadInt32(4);
                    if(n==0||(n&1)!=0||len<2||len>4088){Thread.Sleep(20);continue;}
                    var buf=new byte[len];v.ReadArray<byte>(8,buf,0,len);
                    Thread.MemoryBarrier();if(n!=v.ReadInt32(0))continue;
                    var s=Json.Deserialize<Map>(Encoding.UTF8.GetString(buf));
                    long stamp=Int64.Parse((string)s["stamp"]);s.Remove("stamp");
                    if(action=="stop"&&key.Length==32&&key.Equals(s["session"])){
                        using(var signal=EventWaitHandle.OpenExisting(Channel+".Stop."+key))signal.Set();
                    }
                    string target=s.ContainsKey("target")?(string)s["target"]:"";
                    s.Remove("target");
                    if(action=="scan"&&Equals(s["stage"],"qr")&&!Connected()&&FindPictureFolder(target,(string)s["session"])){
                        try{
                            string image=Picture(stamp);
                            if(image!=null&&n==v.ReadInt32(0))s["qr"]=image;
                        }catch(IOException){}
                    }
                    return s;
                }
                return State("panel","starting","");
            }
        }catch(FileNotFoundException){return External(action);}
    }
    static void EndChild(){
        var p=child;child=null;
        if(p==null)return;
        try{if(!p.HasExited){p.Kill();p.WaitForExit(2500);}}catch{}finally{p.Dispose();}
    }
    static void Fail(string why,string detail) {
        EndChild();Phase=why;Detail=detail;Publish();
    }
    static void Begin(){
        try{
            if(!Valid(account)){Fail("error","请输入有效的 QQ 号。");return;}
            if(!CanChoose()||!Listening(3120)||Listening(6099)||Connected()){
                Fail("busy","请先确认哈基米运行正常，并关闭其他 NapCat 实例。");return;
            }
            string token;
            try{token=HostToken();}
            catch(ArgumentException){Fail("error","该号码是主人账号，请改用机器人小号。");return;}
            catch{Fail("error","请检查哈基米反向连接的地址和认证设置。");return;}
            Configure(token);
            initialStamp=Stamp();began=DateTime.UtcNow;
            var cmd=new ProcessStartInfo(Path.Combine(Bin,"node.exe"),"index.js"){
                WorkingDirectory=Bin,UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,
                RedirectStandardError=true,StandardOutputEncoding=Encoding.UTF8,StandardErrorEncoding=Encoding.UTF8
            };
            cmd.EnvironmentVariables.Clear();
            foreach(string name in new[]{"SystemRoot","WINDIR","PATH","PATHEXT","COMSPEC","TEMP","TMP","LANG","TZ","ProgramData","ProgramFiles"}){
                var val=Environment.GetEnvironmentVariable(name);
                if(!String.IsNullOrEmpty(val))cmd.EnvironmentVariables[name]=val;
            }
            cmd.EnvironmentVariables["NAPCAT_WORKDIR"]=folder;
            cmd.EnvironmentVariables["NAPCAT_QQ_DATA_DIR"]=Path.Combine(folder,"qq-data");
            child=new Process{StartInfo=cmd};
            DataReceivedEventHandler receive=(o,e)=>{
                if(String.IsNullOrEmpty(e.Data))return;
                if(e.Data.Contains("无法重复登录"))duplicate=true;
                if(e.Data.Contains("二维码已被扫描"))scanned=true;
                if(e.Data.Contains("WebSocket反向服务:")&&e.Data.Contains("已启动")&&e.Data.Contains("ws://127.0.0.1:3120/onebot/v11/ws"))reported=true;
            };
            child.OutputDataReceived+=receive;child.ErrorDataReceived+=receive;
            child.Start();child.BeginOutputReadLine();child.BeginErrorReadLine();
        }catch{Fail("error","启动失败，请检查 NapCat连接助手和本地配置。");}
    }
    static void Tick(){
        if(child==null)return;
        try{
            if(child.HasExited){Fail("error","NapCat 已退出，请停止本次连接后重试。");return;}
            if(WrongProfile()){Fail("mismatch","扫码号码与小号不一致，本次登录已停止。");return;}
            if(duplicate){Fail("duplicate","请先退出桌面 QQ 中的小号，手机和大号可以保持登录。");return;}
            if(Connected()){
                if(!linkedOnce){
                    linkedOnce=true;
                    try{
                        if(!File.Exists(LastAccount)||IsLink(LastAccount)||File.ReadAllText(LastAccount).Trim()!=account)Save(LastAccount,account);
                        ready=true;
                    }catch{Detail="连接已建立，但本次未能记住号码。";}
                }
            }
            else if(linkedOnce||reported){Phase="reconnecting";Publish();return;}
            if(linkedOnce){Phase="connected";Publish();return;}
            long stamp=Stamp(),now=DateTime.UtcNow.Ticks;
            if(stamp>initialStamp&&stamp!=currentStamp){if(currentStamp!=0)scanned=false;currentStamp=stamp;}
            if(scanned)Phase="scanned";
            else if(Fresh(currentStamp,initialStamp,now))Phase="qr";
            else if(currentStamp>0||DateTime.UtcNow-began>TimeSpan.FromSeconds(105))Phase="expired";
            if(DateTime.UtcNow-began>TimeSpan.FromMinutes(5)){Fail("expired","扫码超时，请停止本次连接后重试。");return;}
            Publish();
        }catch(IOException){}catch{Fail("error","小号状态不可用，请停止本次连接后重试。");}
    }
    static void Serve(){
        bool first;
        using(var mutex=new Mutex(true,Guard,out first)){
            if(!first)return;
            var access=new MemoryMappedFileSecurity();
            access.AddAccessRule(new AccessRule<MemoryMappedFileRights>(Owner,MemoryMappedFileRights.FullControl,AccessControlType.Allow));
            var events=new EventWaitHandleSecurity();
            events.AddAccessRule(new EventWaitHandleAccessRule(Owner,EventWaitHandleRights.FullControl,AccessControlType.Allow));
            bool created;
            using(stop=new EventWaitHandle(false,EventResetMode.ManualReset,Channel+".Stop."+Session,out created,events))
            using(var mm=MemoryMappedFile.CreateNew(Channel,4096,MemoryMappedFileAccess.ReadWrite,MemoryMappedFileOptions.None,access,HandleInheritability.None))
            using(view=mm.CreateViewAccessor()){
                try{
                    Publish();
                    Begin();
                    // The panel signals this session's stop event. No window or message pump.
                    while (!stop.WaitOne(900)) Tick();
                }finally{EndChild();}
            }
        }
    }
    static void Reply(Map result){
        var bytes=Encoding.UTF8.GetBytes(Json.Serialize(result));
        using(var output=Console.OpenStandardOutput())output.Write(bytes,0,bytes.Length);
    }
    static int Main(string[] args){
        try{
            if(args.Length==0)return 1;
            string act=args[0];
            try{ready=Profile();}
            catch(IOException){ready=false;}
            catch(UnauthorizedAccessException){ready=false;}
            if(!ready)SetAccount("");
            if(act=="begin"){
                using(var input=new StreamReader(Console.OpenStandardInput(),Encoding.UTF8)){
                    requested=(input.ReadLine()??"").Trim();
                }
                if(requested.Length>0)SetAccount(requested);
                Serve();return 0;
            }
            if(act=="compat"){
                bool verified=false;
                try{verified=CanChoose()&&HostToken().Length>0;}catch{}
                Reply(new Map{{"host",verified},{"runtime",CanChoose()},{"remembered",ready},{"configured",ready&&RouteReady()}});
                return 0;
            }
            if(act=="check"){Reply(new Map{{"profile",ready},{"route",ready&&RouteReady()},{"bridge",Listening(3120)},{"link",Connected()}});return 0;}
            if(!new[]{"status","scan","show","minimize","stop"}.Contains(act))return 1;
            Reply(Snapshot(act,args.Length==2?args[1]:""));return 0;
        }catch{
            if(args.Length==0||args[0]!="begin")Reply(State("idle","unavailable","本机账号配置不可用，请检查 NapCat 安装目录。"));
            return 2;
        }
    }
}
