// 站点对外视图：渲染层只需要展示信息与「能力标志」，会话/密码/token 一律不出主进程
// （session.cookie / session.accessToken 是可直接接管账号的凭据）

/** Key 打码：短 Key 全遮，长 Key 保留首尾便于辨识 */
export function maskKey(key) {
  if (!key || typeof key !== 'string') return null;
  if (key.length <= 12) return '••••';
  return `${key.slice(0, 8)}…${key.slice(-4)}`;
}

export function toPublicStation(station) {
  if (!station) return null;
  const {
    session, password, accessToken, refreshToken, token, apiKey,
    pricing, todayUsage,
    ...rest
  } = station;
  return {
    ...rest,
    hasPassword: Boolean(password),
    hasSession: Boolean(session?.cookie || session?.accessToken),
    sessionInvalid: Boolean(station.sessionInvalid),
    sessionError: station.sessionError ?? null,
    sessionInvalidAt: station.sessionInvalidAt ?? null,
    keys: (station.keys ?? []).map((k) => ({ ...k, key: maskKey(k.key) })),
  };
}
