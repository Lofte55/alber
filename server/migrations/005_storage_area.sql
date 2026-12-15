-- Занятая площадь партии на хранении (решение владельца 15.12.2026): оператор указывает м² при выгрузке,
-- заполненность склада/площадки = сумма площадей партий на хранении / ёмкость ресурса в м².

ALTER TABLE svh_consignments ADD COLUMN stored_area_m2 numeric(12,2);
ALTER TABLE svh_movements ADD COLUMN area_m2 numeric(12,2);
ALTER TABLE svh_operations ADD COLUMN area_m2 numeric(12,2);

-- Только демо-предприятия: проставить площадь уже лежащим на складе демо-партиям (≈1,5 м² на место), чтобы схема заполненности не была пустой.
UPDATE svh_consignments k SET stored_area_m2 = round(greatest(coalesce(k.stored_packages, 1), 1) * 1.5, 0)
  FROM tenants t WHERE t.id = k.tenant_id AND t.name LIKE '%(демо)' AND k.placement = 'STORED' AND k.stored_area_m2 IS NULL;
