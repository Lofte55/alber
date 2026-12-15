/**
 * RBAC: права + scope (организация, объекты). Должности в бизнес-логику не зашиты:
 * роли — это наборы прав, создаваемые из шаблонов для каждого предприятия.
 */
export const PERMISSIONS = {
  // Администрирование
  'tenant.manage': 'Управление предприятием и настройками',
  'member.invite': 'Приглашение сотрудников',
  'member.manage': 'Изменение прав и отзыв доступа сотрудников',
  'site.manage': 'Объекты и модули',
  'resource.manage': 'Ресурсы: пути, ворота, зоны, места',
  'legal.manage': 'Юридические лица',
  // Справочники
  'client.read': 'Просмотр клиентов',
  'client.manage': 'Ведение клиентов и представителей',
  'broker.manage': 'Ведение брокеров',
  'document.read': 'Просмотр документов',
  'document.upload': 'Загрузка документов',
  'audit.read': 'Журнал действий',
  // Модули (этапы B–E подключают реальные операции)
  'rail.observe': 'Тупик: просмотр',
  'rail.reconcile': 'Тупик: перепись и сверка',
  'rail.confirm_event': 'Тупик: подтверждение событий',
  'booking.read': 'Брони: просмотр',
  'booking.create': 'Брони: создание',
  'booking.confirm': 'Брони: подтверждение',
  'svh.read': 'СВХ: просмотр',
  'svh.receive': 'СВХ: приём',
  'svh.customs.record': 'СВХ: запись таможенных отметок',
  'svh.customs.verify': 'СВХ: проверка таможенных подтверждений',
  'svh.handling.execute': 'СВХ: грузовые операции',
  'svh.release.verify': 'СВХ: проверка выпуска',
  'svh.issue': 'СВХ: выдача груза',
  'finance.read': 'Финансы: просмотр',
  'contract.manage': 'Договоры',
  'tariff.manage': 'Тарифы',
  'charge.approve': 'Подтверждение начислений',
  'invoice.record': 'Регистрация счетов',
  'payment.confirm': 'Подтверждение платежей',
  'report.read': 'Отчёты',
  'report.finance.read': 'Финансовые отчёты',
  'report.export': 'Экспорт отчётов',
} as const;

export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

/** Полномочия высокого риска: для их носителя обязательна MFA (проектное решение). */
export const MFA_PERMISSIONS: Permission[] = [
  'tenant.manage', 'member.invite', 'member.manage', 'tariff.manage', 'charge.approve',
  'invoice.record', 'payment.confirm', 'report.finance.read', 'svh.release.verify', 'svh.issue',
];

export const ROLE_TEMPLATES: { key: string; name: string; description: string; permissions: Permission[] }[] = [
  {
    key: 'owner', name: 'Владелец', description: 'Администрирование предприятия и просмотр всех модулей. Операционные права назначаются отдельно.',
    permissions: ['tenant.manage', 'member.invite', 'member.manage', 'site.manage', 'resource.manage', 'legal.manage',
      'client.read', 'client.manage', 'broker.manage', 'document.read', 'audit.read',
      'rail.observe', 'booking.read', 'svh.read', 'finance.read', 'report.read', 'report.finance.read', 'report.export', 'contract.manage', 'tariff.manage'],
  },
  {
    key: 'manager', name: 'Руководитель', description: 'Сводка, отчёты, проблемы по всем разрешённым объектам.',
    permissions: ['rail.observe', 'svh.read', 'booking.read', 'finance.read', 'report.read', 'report.export',
      'client.read', 'document.read', 'audit.read'],
  },
  {
    key: 'svh_operator', name: 'Оператор СВХ', description: 'Приём, оформление и операции СВХ.',
    permissions: ['svh.read', 'svh.receive', 'svh.customs.record', 'svh.handling.execute', 'client.read', 'document.read', 'document.upload', 'report.read'],
  },
  {
    key: 'svh_supervisor', name: 'Старший смены СВХ', description: 'Записывает подтверждения инспектора, проверяет выпуск, подтверждает выдачу.',
    permissions: ['svh.read', 'svh.customs.verify', 'svh.release.verify', 'svh.issue', 'client.read', 'document.read', 'report.read'],
  },
  {
    key: 'rail_dispatcher', name: 'Диспетчер тупика', description: 'Вагоны, заявки подачи/уборки, перепись.',
    permissions: ['rail.observe', 'rail.reconcile', 'rail.confirm_event', 'booking.read', 'booking.create', 'booking.confirm', 'client.read', 'document.read', 'document.upload', 'report.read'],
  },
  {
    key: 'guard', name: 'Охрана / приёмосдатчик', description: 'Факты въезда и перепись — по отдельному разрешению.',
    permissions: ['rail.observe'],
  },
  {
    key: 'svh_executor', name: 'Исполнитель / представитель СВХ', description: 'Задания на погрузку и выгрузку.',
    permissions: ['svh.read'],
  },
  {
    key: 'client_manager', name: 'Менеджер клиентов', description: 'Клиенты, представители, брокеры, брони.',
    permissions: ['client.read', 'client.manage', 'broker.manage', 'booking.read', 'booking.create', 'booking.confirm', 'document.read', 'document.upload', 'report.read', 'contract.manage'],
  },
  {
    key: 'accountant', name: 'Бухгалтер', description: 'Начисления, счета, оплаты, финансовые отчёты.',
    permissions: ['finance.read', 'charge.approve', 'invoice.record', 'payment.confirm', 'report.read', 'report.finance.read', 'client.read', 'document.read', 'contract.manage'],
  },
];

export const MODULES = ['SVH', 'RAIL', 'PLACES'] as const;
export type Module = (typeof MODULES)[number];

export function needsMfa(perms: Iterable<string>): boolean {
  for (const p of perms) if ((MFA_PERMISSIONS as string[]).includes(p)) return true;
  return false;
}
