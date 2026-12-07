// 服务进程启动时执行一次：把后台队列的入队端、上传文件的存放处交给 core。
// 队列的消费在独立的 worker 进程里。
export async function register(): Promise<void> {
  // 两者都依赖本机资源，只在 Node 运行时可用：按需动态导入，不会被打进边缘运行时的包。
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const [{ attachLazyQueue }, { attachLocalAssetStore }] = await Promise.all([
      import("./lib/server/queue"),
      import("./lib/server/asset-store"),
    ]);
    attachLazyQueue();
    attachLocalAssetStore();
  }
}
