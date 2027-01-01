import type { ProviderCandidate,getProviderSkill } from './core.js';
import type { ScopeOptions } from './types.js';
/** 七版宿主实际使用的最小服务契约，兼容旧版可选服务与返回值。 */
export interface ProviderControl {
    invalidate: () => void;
    signal?: AbortSignal;
}
interface SkillProvider {
    name: string;
    list: (options?: ScopeOptions) => Promise<ProviderCandidate[]>;
    get: (candidate: ProviderCandidate, options?: ScopeOptions) => ReturnType<typeof getProviderSkill>;
}
interface Skills {
    invalidate?: () => void;
    registerProvider: (factory: (control: ProviderControl) => SkillProvider) => (() => void);
}
interface Session {
    id?: string;
    header?: {
        id?: string;
        cwd?: string;
        agentPreset?: string;
    };
}
export interface WorkspaceEnvironmentResource {
    readonly kind: string;
    readonly path?: unknown;
}
export interface WorkspaceEnvironment {
    readonly id?: unknown;
    readonly resources?: readonly WorkspaceEnvironmentResource[];
}
/** 宿主登记的工作区及其默认环境（DSH 0.4）：经 defaultEnvironmentId 读取环境内全部 { kind: 'dir' } 目录资源。 */
interface WorkspaceRegistry {
    list?: () => Iterable<{ id?: unknown; defaultEnvironmentId?: unknown; title?: unknown }>;
    environments?: {
        get?: (id: string) => WorkspaceEnvironment | undefined;
    };
}
interface Sessions {
    list: () => Session[];
    get?: (id: string) => Session | undefined;
}
/** 一次工具调用的身份：发起调用的 Agent 以会话为标识，取消信号由调用方持有。 */
export interface ToolRun {
    agent?: {
        id?: unknown;
        kind?: unknown;
        origin?: unknown;
        ctx?: unknown;
        session?: {
            header?: {
                origin?: unknown;
                parentSession?: unknown;
            };
        };
    };
    signal: AbortSignal;
}
export interface UserQuestionOption {
    label: string;
    description?: string;
}
export interface UserQuestion {
    id: string;
    header?: string;
    question: string;
    detail?: string;
    options: readonly UserQuestionOption[];
}
export interface UserQuestionAnswer {
    answers?: readonly {
        id?: unknown;
        selected?: unknown;
        custom?: unknown;
    }[];
}
export interface UserQuestionsService {
    ask: (input: { questions: readonly UserQuestion[]; agent: unknown; signal?: AbortSignal }) => Promise<UserQuestionAnswer>;
}
/** 宿主工具注册的最小契约；参数、输出与展示的完整形状由宿主工具文档约定。 */
export interface ToolDefinition {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
    output: {
        schema: Record<string, unknown>;
        render: (args: unknown, value: unknown) => { type: "text"; text: string }[];
        /** Host 随工具结果持久化的展示投影，供客户端对话行读取；必须是纯函数。 */
        presentationMeta?: (args: unknown, value: unknown) => unknown;
    };
    execute: (args: unknown, exec: ToolRun) => Promise<unknown>;
    timeoutMs?: number;
    isConcurrencySafe?: (args: unknown) => boolean;
}
interface Tools {
    register: (definition: ToolDefinition) => () => void;
}
export interface Agent {
    id: string;
    ctx: {
        skills?: Skills;
        get?: (key: 'skills') => Skills | undefined;
    };
}
interface Services {
    forgeEnterpriseBase: {
        registerSkillInventory?: (read: () => Promise<Array<{name: string; scope: string; enabled: boolean; source: string}>>) => () => void;
        network?: {
            zone?: 'dev' | 'office' | null;
        } | null;
        skillsManager?: {
            dev?: { serverUrl: string; namespaceId: string };
            office?: { serverUrl: string; namespaceId: string };
        };
    };
    credentials?: {
        resolve?: (ref: string) => Promise<{ value?: unknown } | undefined>;
    };
    workspaceRegistry: WorkspaceRegistry;
    sessions: Sessions;
    tools: Tools;
    agents: {
        list: () => Agent[];
        roots?: () => Agent[];
        get?: (id: string) => Agent | undefined;
    };
    userQuestions?: UserQuestionsService;
    agentPresets?: {
        composedPreset?: (agentCtx: unknown) => unknown;
    };
    desktopProfiles: {
        current?: {
            name: string;
            dir: string;
        };
    };

}
export interface HostContext {
    fiber?: {
        rawConfig?: unknown;
    };
    inject?: (names: ['forgeEnterpriseBase'], apply: (scope: Pick<Services, 'forgeEnterpriseBase'>) => void | (() => void)) => unknown;
    get?: <K extends keyof Services>(key: K) => Services[K] | undefined;
    sessions?: Sessions;
    skills: Skills;
    /** 必需注入；直接调用 apply 的替身宿主可能缺失，装配时按缺失拒绝。 */
    tools?: Tools;
    connection?: {
        fetch: {
            register: (route: {
                path: string;
                methods: string[];
                requestBody?: "buffered" | "streaming";
                fetch: (request: Request) => Promise<Response>;
            }) => () => void;
        };
        /** Newer Hosts: Host/Origin source policy plus credential verification. */
        admit?: (request: {
            headers: Record<string, string | string[] | undefined>;
            method?: string;
            url?: string;
        }) => { peer: unknown } | { rejection: 401 | 403 | 503 } | undefined;
        authentication?: {
            authenticate?: (request: {
                headers: Record<string, string | string[] | undefined>;
                method?: string;
                url?: string;
            }) => { peer: unknown } | { rejection: 401 | 403 | 503 } | undefined;
        };
    };
    logger: {
        warn: (message: string) => void;
    };
    effect: (effect: () => (() => void) | void, label: string) => unknown;
    emit?: (event: string, ...args: unknown[]) => unknown;
    on?: {
        (event: 'agent/created' | 'agent/disposed', handler: (event: {
            agent: Agent;
        }) => void): (() => void) | void;
        (event: 'agent-preset/selected', handler: (...args: unknown[]) => void): (() => void) | void;

    };
}
