import msvcrt
import queue
import sys
import threading
import tkinter as tk
import webbrowser
from pathlib import Path
from tkinter import ttk, messagebox
import uiautomation as 自动
import vosk
from phone import 通话轮次, 设备, 连接, 模型地址
from standby import 待机

目录 = Path(sys.argv[1])
模型目录 = 目录/'models'/'vosk-model-small-cn-0.22'


def 运行(状态, 参数, 消息):
    try:
        with 自动.UIAutomationInitializerInThread():
            线路 = 设备()
            if len(线路) != 1:
                raise ValueError('未检测到唯一双向线路，请检查音频设备')
            请求 = 连接(*参数[:2])
            if 参数[2]:
                模型地址(参数[2])
                if not 参数[3]:
                    raise ValueError('请填写模型名称')
            模型 = vosk.Model(str(模型目录))
            待机(目录, 状态, 请求, 参数[2:], 模型, 线路[0], 消息.put)
    except Exception as 错误:
        消息.put(str(错误) if type(错误) is ValueError else '启动失败，请检查设备、网络与授权 ('+type(错误).__name__+')')
    finally:
        状态.停止()
        消息.put(None)


def 面板():
    窗 = tk.Tk()
    窗.title('哈基米 · QQ 语音电话')
    窗.resizable(False,False)
    窗.option_add('*Font',('Microsoft YaHei UI',10))
    样式 = ttk.Style()
    样式.theme_use('clam')
    样式.configure('TButton',padding=8,font=('Microsoft YaHei UI',10))
    样式.configure('Call.TButton',background='#146353',foreground='white')
    样式.map('Call.TButton',background=[('active','#094735')])
    tk.Label(窗,text='QQ 语音电话',anchor='w',padx=22,pady=14,bg='#143934',fg='white',
             font=('Microsoft YaHei UI',16,'bold')).pack(fill='x')
    区 = ttk.Frame(窗,padding=(22,14))
    区.pack()
    消息 = queue.Queue()
    状态 = None
    提示 = tk.StringVar(value='未启动')
    输入 = []
    for 行,(名,值,密) in enumerate([('控制台端口','3120',False),('控制台令牌','',True),
                           ('独立 API 基址','',False),('模型名称','',False),('API 密钥','',True)]):
        ttk.Label(区,text=名).grid(row=行,column=0,sticky='w')
        格 = ttk.Entry(区,width=37,show='*' if 密 else '')
        格.insert(0,值)
        格.grid(row=行,column=1,padx=(10,0),pady=5,ipady=3)
        输入.append(格)
    ttk.Label(区,textvariable=提示,foreground='#125648',wraplength=400).grid(row=5,columnspan=2,sticky='w',pady=12)
    工具 = ttk.Frame(区)
    工具.grid(row=6,columnspan=2,sticky='ew')

    def 刷新():
        nonlocal 状态
        while not 消息.empty():
            内容 = 消息.get_nowait()
            if 内容 is None:
                状态 = None
                开关.configure(text='开始待机')
            else:
                提示.set(内容)
        窗.after(100,刷新)

    def 切换():
        nonlocal 状态
        if 状态:
            状态.停止()
            提示.set('正在停止，通话请在 QQ 挂断')
            return
        参数 = [格.get().strip() for 格 in 输入]
        范围 = '主人及 QQ 私聊白名单，使用独立模型' if 参数[2] else '仅主人，使用桌宠及其记忆'
        if not messagebox.askokcancel('开启自动接听和主人回拨',范围+'。通话内容会交给所选模型和语音合成服务。请确认虚拟线路仅供机器人使用。'):
            return
        状态 = 通话轮次()
        开关.configure(text='停止待机')
        提示.set('检查环境中')
        threading.Thread(target=运行,args=(状态,参数,消息),daemon=True).start()

    def 检测():
        提示.set('双向虚拟线路已识别' if len(设备()) == 1 else '需安装并启用一对虚拟线路，安装后重开程序')

    def 退出():
        if 状态:
            状态.停止()
        窗.destroy()

    开关 = ttk.Button(工具,text='开始待机',command=切换,style='Call.TButton')
    开关.pack(side='left')
    ttk.Button(工具,text='检测线路',command=检测).pack(side='left',padx=10)
    ttk.Button(工具,text='声卡官网',command=lambda:webbrowser.open('https://vb-audio.com/Cable/')).pack(side='left')
    窗.protocol('WM_DELETE_WINDOW',退出)
    检测()
    刷新()
    窗.mainloop()


if __name__ == '__main__':
    if '--check' in sys.argv:
        vosk.Model(str(模型目录))
        print('UI OK',len(设备()))
    else:
        with (目录/'panel.lock').open('a+b') as 锁:
            锁.seek(0)
            try:
                msvcrt.locking(锁.fileno(),msvcrt.LK_NBLCK,1)
            except OSError:
                messagebox.showinfo('哈基米','已打开电话窗口')
            else:
                面板()
