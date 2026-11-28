/* state.js — 全局可变状态（经典脚本顶层 let，跨文件共享全局词法作用域） */
let CURRENT=null;        // 当前会话 id（null = 未开始/新会话）
let FRAMES=[];           // 容器（顶层框）列表，来自 /api/state
let ATTACHED=[];         // 指定组件上下文 chips
let CTRL=null;           // 对话 SSE 的 AbortController
let PRESETVALS={};       // MCP 预设值映射（id -> 表单值），来自 /api/config
let DOCS=[];             // 当前打开的 .pen 文档列表，来自 /api/documents
let DOCS_MANUAL=false;   // true = 手动输入 URI 模式；false = 文档下拉模式
let G_PAR=1;             // 全局默认并行 agent 数（来自 /api/config agent.parallelAgents）
let GOAL='';             // 本会话目标（/goal 设置）
let PLANMODE=false;      // 计划模式（/plan 切换：只读、先出计划待确认）
let ADDED_MODELS=[];     // 可选模型库 [{provider,base,model}]
let ALL_MODELS=[];       // 最近一次「获取模型列表」的结果（模型 id 字符串数组）
