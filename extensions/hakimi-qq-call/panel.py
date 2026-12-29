import json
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
from calls import 诊断窗口
from phone import (
    通话轮次,
    设备,
    枚举音频设备,
    选择线路,
    设备名,
    连接,
    模型地址,
    读取配置,
    保存配置,
)
from standby import 待机, 拉取联系人索引

目录 = Path(sys.argv[1])
模型目录 = 目录 / 'models' / 'vosk-model-small-cn-0.22'
自动选项 = '自动匹配'


def _格式化设备项(表):
    return [自动选项] + [f'[{序}] {名}' for 序, 名 in 表]


def _还原下拉值(偏好, 选项表):
    字 = str(偏好 or '').strip()
    if not 字:
        return 自动选项
    for 项 in 选项表:
        if 项 == 字 or (项 != 自动选项 and 字.lower() in 项.lower()):
            return 项
    return 字


def _取偏好值(下拉文本):
    字 = str(下拉文本 or '').strip()
    return '' if (not 字 or 字 == 自动选项) else 字


def 运行(状态, 配置, 消息):
    try:
        with 自动.UIAutomationInitializerInThread():
            线路 = 选择线路(配置.get('preferredInput', ''), 配置.get('preferredOutput', ''))
            超时秒 = int(配置.get('requestTimeoutSec') or 60)
            允许局域网 = bool(配置.get('allowLanHttp'))
            请求 = 连接(配置.get('consolePort', 3120), 配置.get('consoleToken', ''), 超时秒=超时秒)
            接口地址 = str(配置.get('apiBaseUrl') or '').strip()
            模型名称 = str(配置.get('apiModel') or '').strip()
            接口密钥 = str(配置.get('apiKey') or '').strip()
            if 接口地址:
                模型地址(接口地址, 允许局域网=允许局域网)
                if not 模型名称:
                    raise ValueError('填写独立 API 基址时必须同时填写模型名称')
            模型 = vosk.Model(str(模型目录))
            待机(
                目录,
                状态,
                请求,
                (接口地址, 模型名称, 接口密钥),
                模型,
                线路,
                消息.put,
                主人显示名=str(配置.get('ownerDisplayName') or '').strip(),
                超时秒=超时秒,
                允许局域网=允许局域网,
            )
    except Exception as 错误:
        消息.put(
            str(错误) if type(错误) is ValueError
            else '启动失败，请检查设备、网络与授权 (' + type(错误).__name__ + ': ' + str(错误)[:120] + ')'
        )
    finally:
        状态.停止()
        消息.put(None)


def 面板():
    初始 = 读取配置(目录)
    窗 = tk.Tk()
    窗.title('哈基米 · QQ 语音电话')
    窗.resizable(False, False)
    窗.option_add('*Font', ('Microsoft YaHei UI', 10))
    样式 = ttk.Style()
    样式.theme_use('clam')
    样式.configure('TButton', padding=7, font=('Microsoft YaHei UI', 10))
    样式.configure('Call.TButton', background='#146353', foreground='white')
    样式.map('Call.TButton', background=[('active', '#094735')])
    tk.Label(
        窗, text='QQ 语音电话', anchor='w', padx=22, pady=12,
        bg='#143934', fg='white', font=('Microsoft YaHei UI', 15, 'bold'),
    ).pack(fill='x')

    区 = ttk.Frame(窗, padding=(20, 12))
    区.pack()
    消息 = queue.Queue()
    状态 = None
    提示 = tk.StringVar(value='未启动')

    输入框 = {}
    文本字段 = [
        ('consolePort', '控制台端口', str(初始['consolePort']), False),
        ('consoleToken', '控制台令牌', 初始['consoleToken'], True),
        ('apiBaseUrl', '独立 API 基址', 初始['apiBaseUrl'], False),
        ('apiModel', '模型名称', 初始['apiModel'], False),
        ('apiKey', 'API 密钥', 初始['apiKey'], True),
        ('requestTimeoutSec', '请求超时(秒)', str(初始['requestTimeoutSec']), False),
        ('ownerDisplayName', '主人显示名(可选)', 初始['ownerDisplayName'], False),
    ]
    行号 = 0
    for 键, 名, 值, 密 in 文本字段:
        ttk.Label(区, text=名).grid(row=行号, column=0, sticky='w')
        格 = ttk.Entry(区, width=38, show='*' if 密 else '')
        格.insert(0, 值)
        格.grid(row=行号, column=1, padx=(10, 0), pady=4, ipady=2, sticky='ew')
        输入框[键] = 格
        行号 += 1

    允许局域网变量 = tk.BooleanVar(value=bool(初始.get('allowLanHttp')))
    ttk.Checkbutton(区, text='允许独立模型使用局域网 HTTP 地址', variable=允许局域网变量).grid(
        row=行号, column=1, padx=(10, 0), pady=3, sticky='w',
    )
    行号 += 1

    输入表, 输出表 = 枚举音频设备()
    输入选项 = _格式化设备项(输入表)
    输出选项 = _格式化设备项(输出表)

    ttk.Label(区, text='录音设备(收QQ声)').grid(row=行号, column=0, sticky='w')
    录音框 = ttk.Combobox(区, width=36, values=输入选项)
    录音框.set(_还原下拉值(初始.get('preferredInput'), 输入选项))
    录音框.grid(row=行号, column=1, padx=(10, 0), pady=4, sticky='ew')
    行号 += 1

    ttk.Label(区, text='播放设备(传给QQ)').grid(row=行号, column=0, sticky='w')
    播放框 = ttk.Combobox(区, width=36, values=输出选项)
    播放框.set(_还原下拉值(初始.get('preferredOutput'), 输出选项))
    播放框.grid(row=行号, column=1, padx=(10, 0), pady=4, sticky='ew')
    行号 += 1

    ttk.Label(区, textvariable=提示, foreground='#125648', wraplength=440, justify='left').grid(
        row=行号, columnspan=2, sticky='w', pady=10,
    )
    行号 += 1
    工具 = ttk.Frame(区)
    工具.grid(row=行号, columnspan=2, sticky='ew')

    def 收集配置():
        try:
            端口 = int(输入框['consolePort'].get().strip() or '3120')
        except ValueError:
            端口 = 3120
        try:
            超时 = int(输入框['requestTimeoutSec'].get().strip() or '60')
        except ValueError:
            超时 = 60
        return {
            'consolePort': 端口,
            'consoleToken': 输入框['consoleToken'].get().strip(),
            'apiBaseUrl': 输入框['apiBaseUrl'].get().strip(),
            'apiModel': 输入框['apiModel'].get().strip(),
            'apiKey': 输入框['apiKey'].get().strip(),
            'allowLanHttp': bool(允许局域网变量.get()),
            'requestTimeoutSec': 超时,
            'ownerDisplayName': 输入框['ownerDisplayName'].get().strip(),
            'preferredInput': _取偏好值(录音框.get()),
            'preferredOutput': _取偏好值(播放框.get()),
        }

    def 刷新():
        nonlocal 状态
        while not 消息.empty():
            内容 = 消息.get_nowait()
            if 内容 is None:
                状态 = None
                开关.configure(text='开始待机')
            else:
                提示.set(内容)
        窗.after(100, 刷新)

    def 保存():
        保存配置(目录, 收集配置())
        提示.set('配置已保存到本机，下次打开会自动载入')

    def 切换():
        nonlocal 状态
        if 状态:
            状态.停止()
            提示.set('正在停止，通话请在 QQ 挂断')
            return
        当前配置 = 保存配置(目录, 收集配置())
        范围 = '主人及 QQ 私聊白名单，使用独立模型' if 当前配置['apiBaseUrl'] else '仅主人，使用桌宠及其记忆'
        if not messagebox.askokcancel(
            '开启自动接听和主人回拨',
            范围 + '。通话内容会交给所选模型和语音合成服务。请确认虚拟线路仅供机器人使用。',
        ):
            return
        状态 = 通话轮次()
        开关.configure(text='停止待机')
        提示.set('检查环境中…')
        threading.Thread(target=运行, args=(状态, 当前配置, 消息), daemon=True).start()

    def 检测():
        新入, 新出 = 枚举音频设备()
        录音框['values'] = _格式化设备项(新入)
        播放框['values'] = _格式化设备项(新出)
        try:
            入, 出 = 选择线路(_取偏好值(录音框.get()), _取偏好值(播放框.get()))
            提示.set(f'线路就绪：收音 [{设备名(入)}] / 放音 [{设备名(出)}]')
        except ValueError as 错误:
            提示.set(str(错误))

    def 诊断():
        当前配置 = 收集配置()
        提示.set('正在扫描 QQ 窗口…')

        def 执行():
            try:
                with 自动.UIAutomationInitializerInThread():
                    名字表 = {}
                    if 当前配置['consoleToken']:
                        try:
                            请求 = 连接(当前配置['consolePort'], 当前配置['consoleToken'], 超时秒=10)
                            主人 = str(请求('/api/whitelist').get('ownerQQ') or '')
                            名字表 = 拉取联系人索引(请求, 主人, 当前配置.get('ownerDisplayName', ''))
                        except Exception:
                            pass
                    报告 = 诊断窗口(名字表=名字表)
                    窗.after(0, lambda: messagebox.showinfo('QQ 窗口诊断结果', 报告))
                    消息.put('QQ 窗口诊断完成')
            except Exception as 错误:
                消息.put('诊断失败：' + str(错误)[:120])

        threading.Thread(target=执行, daemon=True).start()

    def 退出():
        if 状态:
            状态.停止()
        窗.destroy()

    开关 = ttk.Button(工具, text='开始待机', command=切换, style='Call.TButton')
    开关.pack(side='left')
    ttk.Button(工具, text='保存配置', command=保存).pack(side='left', padx=(8, 0))
    ttk.Button(工具, text='检测线路', command=检测).pack(side='left', padx=(8, 0))
    ttk.Button(工具, text='诊断 QQ', command=诊断).pack(side='left', padx=(8, 0))
    ttk.Button(工具, text='声卡官网', command=lambda: webbrowser.open('https://vb-audio.com/Cable/')).pack(side='left', padx=(8, 0))
    窗.protocol('WM_DELETE_WINDOW', 退出)
    检测()
    刷新()
    窗.mainloop()


def _命令行检查():
    结果 = {'modelOk': False, 'modelError': '', 'pairCount': 0, 'selected': None}
    try:
        vosk.Model(str(模型目录))
        结果['modelOk'] = True
    except Exception as 错误:
        结果['modelError'] = str(错误)
    配对 = 设备()
    结果['pairCount'] = len(配对)
    配置 = 读取配置(目录)
    try:
        入, 出 = 选择线路(配置.get('preferredInput', ''), 配置.get('preferredOutput', ''))
        结果['selected'] = {'input': 设备名(入), 'output': 设备名(出)}
    except ValueError:
        pass
    print(json.dumps(结果, ensure_ascii=False))
    if not 结果['modelOk']:
        sys.exit(1)


def _命令行诊断():
    配置 = 读取配置(目录)
    名字表 = {}
    if 配置.get('consoleToken'):
        try:
            请求 = 连接(配置.get('consolePort', 3120), 配置['consoleToken'], 超时秒=10)
            主人 = str(请求('/api/whitelist').get('ownerQQ') or '')
            名字表 = 拉取联系人索引(请求, 主人, 配置.get('ownerDisplayName', ''))
        except Exception:
            pass
    with 自动.UIAutomationInitializerInThread():
        print(诊断窗口(名字表=名字表))


if __name__ == '__main__':
    if '--check' in sys.argv:
        _命令行检查()
    elif '--inspect-qq' in sys.argv:
        _命令行诊断()
    else:
        目录.mkdir(parents=True, exist_ok=True)
        with (目录 / 'panel.lock').open('a+b') as 锁:
            锁.seek(0)
            try:
                msvcrt.locking(锁.fileno(), msvcrt.LK_NBLCK, 1)
            except OSError:
                messagebox.showinfo('哈基米', '已打开电话窗口')
            else:
                面板()
