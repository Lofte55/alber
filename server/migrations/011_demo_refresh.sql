-- Демо-предприятия «живут» в сегодняшнем дне: даты сдвигаются вперёд на число дней с прошлого обновления.
-- demo_anchor — день, на который «настроены» даты демо; demo_version — какое дозаполнение уже сделано.
-- Только для предприятий «(демо)»; у реальных предприятий колонки остаются пустыми.
ALTER TABLE tenants ADD COLUMN demo_anchor date;
ALTER TABLE tenants ADD COLUMN demo_version int NOT NULL DEFAULT 0;
