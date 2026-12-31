CREATE TABLE "BackupState" (
  "id" INTEGER NOT NULL PRIMARY KEY DEFAULT 1,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "uploadedRevision" INTEGER NOT NULL DEFAULT 0,
  "lastSuccessAt" DATETIME,
  "lastError" TEXT,
  "clientId" TEXT,
  "account" TEXT
);

INSERT INTO "BackupState" ("id") VALUES (1);

CREATE TRIGGER "backup_Cabinet_insert" AFTER INSERT ON "Cabinet" BEGIN UPDATE "BackupState" SET "revision" = "revision" + 1 WHERE "id" = 1; END;
CREATE TRIGGER "backup_Cabinet_update" AFTER UPDATE ON "Cabinet" BEGIN UPDATE "BackupState" SET "revision" = "revision" + 1 WHERE "id" = 1; END;
CREATE TRIGGER "backup_Cabinet_delete" AFTER DELETE ON "Cabinet" BEGIN UPDATE "BackupState" SET "revision" = "revision" + 1 WHERE "id" = 1; END;
CREATE TRIGGER "backup_Door_insert" AFTER INSERT ON "Door" BEGIN UPDATE "BackupState" SET "revision" = "revision" + 1 WHERE "id" = 1; END;
CREATE TRIGGER "backup_Door_update" AFTER UPDATE ON "Door" BEGIN UPDATE "BackupState" SET "revision" = "revision" + 1 WHERE "id" = 1; END;
CREATE TRIGGER "backup_Door_delete" AFTER DELETE ON "Door" BEGIN UPDATE "BackupState" SET "revision" = "revision" + 1 WHERE "id" = 1; END;
CREATE TRIGGER "backup_Item_insert" AFTER INSERT ON "Item" BEGIN UPDATE "BackupState" SET "revision" = "revision" + 1 WHERE "id" = 1; END;
CREATE TRIGGER "backup_Item_update" AFTER UPDATE ON "Item" BEGIN UPDATE "BackupState" SET "revision" = "revision" + 1 WHERE "id" = 1; END;
CREATE TRIGGER "backup_Item_delete" AFTER DELETE ON "Item" BEGIN UPDATE "BackupState" SET "revision" = "revision" + 1 WHERE "id" = 1; END;
CREATE TRIGGER "backup_Link_insert" AFTER INSERT ON "Link" BEGIN UPDATE "BackupState" SET "revision" = "revision" + 1 WHERE "id" = 1; END;
CREATE TRIGGER "backup_Link_update" AFTER UPDATE ON "Link" BEGIN UPDATE "BackupState" SET "revision" = "revision" + 1 WHERE "id" = 1; END;
CREATE TRIGGER "backup_Link_delete" AFTER DELETE ON "Link" BEGIN UPDATE "BackupState" SET "revision" = "revision" + 1 WHERE "id" = 1; END;
CREATE TRIGGER "backup_InventoryLog_insert" AFTER INSERT ON "InventoryLog" BEGIN UPDATE "BackupState" SET "revision" = "revision" + 1 WHERE "id" = 1; END;
CREATE TRIGGER "backup_InventoryLog_update" AFTER UPDATE ON "InventoryLog" BEGIN UPDATE "BackupState" SET "revision" = "revision" + 1 WHERE "id" = 1; END;
CREATE TRIGGER "backup_InventoryLog_delete" AFTER DELETE ON "InventoryLog" BEGIN UPDATE "BackupState" SET "revision" = "revision" + 1 WHERE "id" = 1; END;
CREATE TRIGGER "backup_User_insert" AFTER INSERT ON "User" BEGIN UPDATE "BackupState" SET "revision" = "revision" + 1 WHERE "id" = 1; END;
CREATE TRIGGER "backup_User_update" AFTER UPDATE ON "User" BEGIN UPDATE "BackupState" SET "revision" = "revision" + 1 WHERE "id" = 1; END;
CREATE TRIGGER "backup_User_delete" AFTER DELETE ON "User" BEGIN UPDATE "BackupState" SET "revision" = "revision" + 1 WHERE "id" = 1; END;
CREATE TRIGGER "backup_Settings_insert" AFTER INSERT ON "Settings" BEGIN UPDATE "BackupState" SET "revision" = "revision" + 1 WHERE "id" = 1; END;
CREATE TRIGGER "backup_Settings_update" AFTER UPDATE ON "Settings" BEGIN UPDATE "BackupState" SET "revision" = "revision" + 1 WHERE "id" = 1; END;
CREATE TRIGGER "backup_Settings_delete" AFTER DELETE ON "Settings" BEGIN UPDATE "BackupState" SET "revision" = "revision" + 1 WHERE "id" = 1; END;
