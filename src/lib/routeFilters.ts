import type { RouteInfo, RouteSide } from '../config/schema';

/**
 * Per-route notification filters.
 *
 * What is stored is the set of DISABLED route ids, so the default is "every
 * route on" and a route the config has never heard of — a new one appearing in
 * the feed — is enabled without anyone having to opt in.
 *
 * This filters at notification time only. The map, the lists and the last-seen
 * views never consult it.
 */

/** Whether alerts about a train on this route should be raised. */
export function routeAlertsEnabled(routeId: string | null | undefined, disabled: readonly string[]): boolean {
  if (!routeId) return true; // no route to filter on (a ghost / unassigned move)
  return !disabled.includes(routeId);
}

/** A group toggle's state: every route on, every route off, or a mix. */
export type GroupState = 'on' | 'off' | 'mixed';

export function groupState(routeIds: readonly string[], disabled: readonly string[]): GroupState {
  const off = routeIds.filter((id) => disabled.includes(id)).length;
  if (off === 0) return 'on';
  return off === routeIds.length ? 'off' : 'mixed';
}

/** Enable or disable a set of routes, leaving every other route as it was. */
export function withRoutes(disabled: readonly string[], routeIds: readonly string[], enabled: boolean): string[] {
  const rest = disabled.filter((id) => !routeIds.includes(id));
  return enabled ? rest : [...rest, ...routeIds.filter((id, i) => routeIds.indexOf(id) === i)];
}

/**
 * What tapping a group toggle does: a fully-on group turns off; anything else
 * (off, or mixed) turns fully on.
 */
export function toggleGroup(disabled: readonly string[], routeIds: readonly string[]): string[] {
  return withRoutes(disabled, routeIds, groupState(routeIds, disabled) !== 'on');
}

export interface RouteGroup {
  key: RouteSide | 'other';
  title: string;
  routes: RouteInfo[];
}

/**
 * Config routes grouped by side, in config order — event and seasonal routes
 * included. A route with no `side` (an older cached config) lands in a third
 * group so it can still be switched; empty groups are omitted.
 */
export function routeGroups(routes: readonly RouteInfo[]): RouteGroup[] {
  const groups: RouteGroup[] = [
    { key: 'north', title: 'North side', routes: routes.filter((r) => r.side === 'north') },
    { key: 'south', title: 'South side', routes: routes.filter((r) => r.side === 'south') },
    { key: 'other', title: 'Other routes', routes: routes.filter((r) => r.side == null) },
  ];
  return groups.filter((g) => g.routes.length > 0);
}
