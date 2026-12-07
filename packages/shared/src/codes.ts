// 业务编号只用于展示和沟通（如 CT-1004），主键仍是 UUID。
// 编号由各表的自增序号从 1001 起生成，去掉前缀后单调递增，不承载业务含义。
export function formatCode(prefix: string, serial: number): string {
  return `${prefix}-${1000 + serial}`;
}
