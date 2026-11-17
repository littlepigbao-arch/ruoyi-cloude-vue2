// CMP（配置化研报解析）路由。
// 工作台 /cmp 已登记 sys_menu(menu_id=2002 目录 / 2003 菜单)：由后端 getRouters 下发，
// 因此不在本地 constantRoutes 里重复声明；此处只保留详情页这类"不进菜单"的子页面。
//
// 详情页 hidden:true —— 它是 /cmp 下钻页面，不应出现在侧边栏。
const cmpRoutes = [
  {
    path: '/cmp/documents/:documentId',
    component: () => import('@/views/cmp/detail'),
    name: 'CmpDocumentDetail',
    hidden: true,
    meta: { title: 'CMP 文档详情' }
  }
]

export default cmpRoutes
