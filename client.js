/**
 * whitebox-workflow 客户端半边：当前没有 UI。
 *
 * 存在的唯一原因是 package.json 声明了 dsh.client.platform='web'——
 * DSH 据此把插件装进带 tools/userQuestions 服务的会话组合。
 * 没有这个导出，宿主加载 ./client 会失败。
 */
window.__ModuleLoader__.load({
  id: 'whitebox-workflow',
  factory: function (require) {
    var module = { exports: {} }
    module.exports = {}
    return module.exports
  },
})
