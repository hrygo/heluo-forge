import { zipSync, strToU8 } from "fflate";
export const nacosConfig = { serverUrl: "https://nacos.corp.example/nacos", namespaceId: "public", usernameEnv: "TEST_NACOS_USER", passwordEnv: "TEST_NACOS_PASSWORD" };
export function useNacosEnvironment(context, overrides = {}) {
  const values = { TEST_NACOS_USER: "svc-ci", TEST_NACOS_PASSWORD: "synthetic-password", FORGE_NACOS_USERNAME: "svc-ci", FORGE_NACOS_PASSWORD: "synthetic-password" };
  Object.assign(values, overrides);
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  const assign = entries => Object.entries(entries).forEach(([key, value]) => {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  });
  context.after(() => assign(previous));
  assign(values);
}
export const skillDocument = name => `---\nname: ${name}\ndescription: 合成测试技能\n---\nTest instructions.\n`;
export function fakeNacos(origin = "https://nacos.corp.example") {
  const calls = [];
  const state = { name: "example-skill", version: "1.0.0", enable: true, token: "synthetic-read-token", status: 200, bytes: null, listData: null, hold: null,
    // 版本详情接口（不计数）的开关：preview=false 模拟实例未提供该接口；versionDetail 覆盖返回体。
    versionStatus: "online", preview: true, versionDetail: null };
  const fetcher = async (url, options = {}) => {
    const u = new URL(url); calls.push({ url: u, options });
    if (u.origin !== origin) throw new Error("Unexpected external network");
    if (state.status !== 200) return new Response("synthetic-server-secret", { status: state.status });
    if (u.pathname.endsWith("/auth/user/login")) return Response.json({ accessToken: state.token, tokenTtl: 18000 });
    if (u.pathname.endsWith("/skills/list")) return Response.json(state.listData ?? { code: 0, data: { totalCount: 1, pageNumber: 1, pagesAvailable: 1, pageItems: [{ name: state.name, description: "合成测试技能", labels: { latest: state.version }, enable: state.enable }] } });
    if (u.pathname === "/nacos/v3/admin/ai/skills") {
      const items = state.listData?.data?.pageItems ?? [{ name: state.name, labels: { latest: state.version }, enable: state.enable }];
      const item = items.find(item => item.name === u.searchParams.get("skillName"));
      return Response.json({ code: 0, data: { ...item, versions: [{ version: item?.labels?.latest, status: state.versionStatus }] } });
    }
    // 不计数的版本详情：文件与客户端下载的 ZIP 逐项对应（说明文档、文本资源、base64 编码的二进制资源）。
    if (u.pathname === "/nacos/v3/admin/ai/skills/version") {
      if (state.preview === false) return new Response(null, { status: 404 });
      return Response.json(state.versionDetail ?? { code: 0, data: { namespaceId: "public", name: state.name, description: "合成测试技能", skillMd: skillDocument(state.name), resource: {
        "scripts:example.txt": { name: "example.txt", type: "scripts", content: "resource" },
        "assets:binary.dat": { name: "binary.dat", type: "assets", content: Buffer.from([0, 255, 17]).toString("base64"), metadata: { encoding: "base64" } },
      } } });
    }
    if (u.pathname === "/nacos/v3/client/ai/skills") {
      if (u.searchParams.get("name") !== state.name || u.searchParams.get("version") !== state.version) return new Response(null, { status: 404 });
      if (state.hold) await state.hold(options.signal);
      return new Response(state.bytes ?? zipSync({ [`${state.name}/SKILL.md`]: strToU8(skillDocument(state.name)), [`${state.name}/scripts/example.txt`]: strToU8("resource"), [`${state.name}/assets/binary.dat`]: new Uint8Array([0, 255, 17]) }), { headers: { "content-type": "application/zip" } });
    }
    throw new Error("Unexpected Nacos API");
  };
  return { fetcher, calls, state };
}
