// 只排除纯显示文件。地图元数据、林地掩膜、建筑实例、占点和导航均参与兼容判断。
// 新增文件默认影响部署，须明确核对用途后才能移出。
export function isMapArt(file: string) {
  return file.endsWith("/tactical.png") || file.endsWith("/trees.bin");
}
