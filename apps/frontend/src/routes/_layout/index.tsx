import { createFileRoute, redirect } from '@tanstack/react-router';

// 首页暂时下线：/ 只是登录后的落地入口，直接转到知识库列表。
//
// 保留这条 index 路由而不是删文件：TanStack 文件式路由里 / 只能由它匹配，
// 删掉后访问 / 会落到默认 404（旧书签、登录回跳都会断）。等首页回来时
// 把这里换回真正的页面组件即可。
export const Route = createFileRoute('/_layout/')({
  beforeLoad: () => {
    throw redirect({ to: '/knowledge' });
  },
});
