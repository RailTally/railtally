-- Car sub-types are styles only from 2026-12-17 (data-model §13): length lives in the item's
-- Length (scale ft). The seed then folds the length sub-types into their main type (core
-- seed/retired.ts), so first copy each one's length into items that have no length yet. A
-- length someone typed is never changed. The 86' high-cube and 52' mill gondola entries stay
-- (renamed "High-cube boxcar" and "Mill gondola"), but their items get the length too.
-- Matched by the seed's global_key, so an entry someone made by hand is left alone, and only
-- while the entry is still the seed's own: one you edited or adopted keeps its meaning (and
-- the seed doesn't retire it either; Codex review of cc8fc76).
UPDATE `item_equipment`
SET `length_scale_ft` = (
  SELECT CASE `rv`.`global_key`
    WHEN 'car_type:boxcar-40' THEN 40
    WHEN 'car_type:boxcar-50' THEN 50
    WHEN 'car_type:boxcar-60' THEN 60
    WHEN 'car_type:boxcar-86-high-cube' THEN 86
    WHEN 'car_type:flatcar-40' THEN 40
    WHEN 'car_type:flatcar-89' THEN 89
    WHEN 'car_type:gondola-52-mill' THEN 52
    WHEN 'car_type:gondola-65-mill' THEN 65
  END
  FROM `reference_values` AS `rv`
  WHERE `rv`.`id` = `item_equipment`.`car_type_id`
)
WHERE `length_scale_ft` IS NULL
  AND `car_type_id` IN (
    SELECT `id` FROM `reference_values`
    WHERE `list_key` = 'car_type'
      AND `user_modified` = 0
      AND `deleted_at` IS NULL
      AND `merged_into_id` IS NULL
      AND `global_key` IN (
        'car_type:boxcar-40', 'car_type:boxcar-50', 'car_type:boxcar-60',
        'car_type:boxcar-86-high-cube', 'car_type:flatcar-40', 'car_type:flatcar-89',
        'car_type:gondola-52-mill', 'car_type:gondola-65-mill'
      )
  );
