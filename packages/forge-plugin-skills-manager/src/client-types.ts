import type * as React from 'react';
import type { addCustomSources,createSkill,listTrash,listWorkspaces,removeCustomSource,scanCustomSourceCandidates,skillDetail,state,updateCustomSource,workspaceSkills } from './core.js';
import type { ImportResult } from './types.js';
export type Translate = (key: string, params?: object) => string;
type Success<T> = T extends {
    error: string;
} ? never : T;
export type ManagerSnapshot = Awaited<ReturnType<typeof state>>;
export type Detail = Success<Awaited<ReturnType<typeof skillDetail>>>;
export type TrashItem = Awaited<ReturnType<typeof listTrash>>[number];
export type ApiRoutes = {
    '/state': ManagerSnapshot;
    [path: `/operation-status?${string}`]: unknown;
    [path: `/nacos/list?${string}`]: import('./nacos.js').NacosPage;
    '/nacos/detail': import('./nacos.js').NacosDetail;
    '/nacos/diff': import('./types.js').NacosUpgradeDiffResult;
    '/nacos/install': { name: string; root: string };
    '/nacos/upgrade': import('./types.js').CatalogUpgradeReceipt;
    [path: `/nacos/install-status?${string}`]: import('./install-operations.js').InstallOutcome;
    '/repos': import('./types.js').RepositoryListView;
    '/repos/add': import('./types.js').Repository;
    '/repos/refresh': import('./types.js').Repository;
    '/repos/remove': { id: string };
    '/repos/detail': import('./types.js').RepositoryDetailView;
    '/repos/install': { name: string; root: string; commit?: string | null };
    [path: `/repos/install-status?${string}`]: import('./install-operations.js').InstallOutcome;
    '/repos/preview': import('./types.js').RepositoryPreviewResult;
    '/repos/update': { name: string; commit: string | null };
    '/repos/rollback': { name: string; commit: string | null };
    '/repos/uninstall': unknown;
    '/repos/clear-pending': { cleared: boolean; recovered?: boolean; name?: string };
    '/workspaces': { items: Awaited<ReturnType<typeof listWorkspaces>> };
    '/workspace-skills': Success<Awaited<ReturnType<typeof workspaceSkills>>>;
    '/import': ImportResult;
    '/detail': Detail;
    '/root-path': { ok: true; root: { key: string; path: string; defaultPath?: string } };
    '/custom-source-add': Success<Awaited<ReturnType<typeof addCustomSources>>>;
    '/custom-source-update': Success<Awaited<ReturnType<typeof updateCustomSource>>>;
    '/custom-source-remove': Success<Awaited<ReturnType<typeof removeCustomSource>>>;
    '/custom-source-scan': Success<Awaited<ReturnType<typeof scanCustomSourceCandidates>>>;
    '/create': Success<Awaited<ReturnType<typeof createSkill>>>;
    '/upload': ImportResult;
    '/delete': unknown;
    '/trash-restore': unknown;
    '/trash-delete': unknown;
    '/enable': unknown;
    '/disable': unknown;
    '/source-enable': unknown;
    '/source-disable': unknown;
    '/category-create': unknown;
    '/category-rename': unknown;
    '/category-delete': unknown;
    '/category-assign': unknown;
    '/category-move': unknown;
    '/category-enable': unknown;
    '/category-disable': unknown;
    '/skill-note': unknown;
    '/sidebar-entry': { enabled: boolean };
};
export type ApiCall = <K extends keyof ApiRoutes>(path: K, options?: RequestInit) => Promise<ApiRoutes[K]>;
export interface ModalProps {
    title: string;
    closeLabel: string;
    onClose: () => void;
    description?: string;
    footer?: React.ReactNode;
    children?: React.ReactNode;
    className?: string;
    contentClassName?: string;
}
export interface SourceSelectOption {
    value?: string;
    label?: React.ReactNode;
    disabled?: boolean;
    danger?: boolean;
    type?: "label" | "separator";
}

export interface SourceSelectProps {
    value?: string;
    values?: readonly string[];
    label: string;
    text?: React.ReactNode;
    ariaLabel?: string;
    disabled?: boolean;
    action?: boolean;
    showLabel?: boolean;
    icon?: React.ReactNode;
    options: SourceSelectOption[];
    onChange: (value: string) => void;
}
export interface SessionSnapshot {
    ids?: string[];
    byId?: Record<string, {
        retainedBy?: {
            mainView?: unknown;
        };
        /** 会话头记录的目录，即会话开始时所在的项目。 */
        cwd?: unknown;
        /** 宿主投影到列表行的会话值；`workingDirectory` 是会话当前的工作目录。 */
        projectionValues?: { workingDirectory?: unknown };
    }>;
    /** 按会话共享的投影值；工作目录的取法与宿主挑选会话目录的规则一致。 */
    projectionsBySession?: Record<string, { values?: { workingDirectory?: unknown } }>;
}
export interface SectionProps {
    t: Translate;
    useSessions?: (selector: (snapshot?: SessionSnapshot) => string | undefined) => string | undefined;
    /** 仅侧边栏主面板消费对话入口发来的定位请求；设置页实例不窃取也不重放。 */
    acceptNavigation?: boolean;
}
export interface Filters {
    query: string;
    source: string;
    status: string;
    /** "" = 按来源目录（默认）；"repo" = 按来源仓库分组。旧存档没有该字段时按默认处理。 */
    group?: string;
}
export interface ViewProps extends SectionProps {
    sessionId?: string;
    /** 当前会话的工作目录，项目页签据此挑选默认工作区，技能市场安装时据此默认预选对应项目工作区；没有会话或宿主未提供目录时缺省。 */
    sessionDirectory?: string;
    scope: string;
    setScope: React.Dispatch<React.SetStateAction<string>>;
    savedFilters: Record<string, Filters>;
    setSavedFilters: React.Dispatch<React.SetStateAction<Record<string, Filters>>>;
    expanded: Record<string, boolean>;
    setExpanded: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
}
export interface WorkspaceDirectoryPicker {
    pickDirectory: () => Promise<string | null>;
}
/** 宿主会话引擎的最小契约：本插件只用到节点定义的注册。 */
export interface ConversationEvents {
    register(definition: unknown): unknown;
}
export interface ClientContext {
    effect: (effect: () => void | (() => void), label?: string) => unknown;
    /** Cordis 的可选服务注入：工作区 UI 或会话引擎缺席时插件照常加载，相应能力不出现。 */
    inject?: (deps: string[], callback: (ctx: ClientContext & { uiWorkspace?: WorkspaceDirectoryPicker; uiConversation?: { events?: ConversationEvents } }) => void) => unknown;
    uiWorkspace?: WorkspaceDirectoryPicker;
    locale: {
        register: (namespace: string, dictionary: Record<string, Record<string, string>>) => () => void;
        bind: (namespace: string) => Translate;
        /** Public LocaleRuntime snapshot: already resolves locale.preference. */
        getLocale?: () => { active: string };
    };
    slots: {
        inject: (name: string, factory: () => unknown) => unknown;
        register: (options: Record<string, unknown>, component: (...args: any[]) => any) => unknown;
    };
}
interface Require {
    (id: 'react'): typeof React;
    (id: 'react-dom'): unknown;
    (id: 'react-dom/client'): unknown;
    (id: 'react/jsx-runtime'): unknown;
}
declare global {
    interface Window {
        __ModuleLoader__: {
            load: (module: {
                id: string;
                factory: (require: Require) => Record<string, unknown>;
            }) => void;
        };
    }
}
/** 文件夹选择器的非标准属性由 Chromium/DSH 提供。 */
declare module 'react' {
    interface InputHTMLAttributes<T> {
        webkitdirectory?: string;
        directory?: string;
    }
}
