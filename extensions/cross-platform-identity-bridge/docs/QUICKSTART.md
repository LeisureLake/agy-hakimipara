# 五分钟跑通插件

环境使用 Node 24 和 npm。选择 TypeScript 或 JavaScript，解压后在空目录中依次执行

```sh
npm ci --offline
npm run dev
npm test
npm run check
npm run build
npm run pack
```

默认例子只响应 /hello-kit。修改欢迎语可编辑设置项 note。要改插件 ID 或版本，同时修改 extension.json 与入口对象的字面量。TS 模板仅支持可擦除语法，使用 Node 内置工具生成 ESM，开发依赖为空。不执行 TypeScript 类型检查，编辑器可加载 sdk.d.ts。

发布包只有 extension.json、index.mjs、README.md、LICENSE。开发包包含需求和检查脚本，不可投稿。控制台选择本地安装，先在隔离环境检查设置、菜单、初次加载、重载和禁用。宿主处于 Lite 时不启动扩展。
