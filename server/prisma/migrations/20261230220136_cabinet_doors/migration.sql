-- CreateTable
CREATE TABLE "Door" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "label" TEXT NOT NULL,
    "cabinetId" TEXT NOT NULL,
    CONSTRAINT "Door_cabinetId_fkey" FOREIGN KEY ("cabinetId") REFERENCES "Cabinet" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Cabinet" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "notes" TEXT,
    "defaultListName" TEXT NOT NULL DEFAULT 'Counter'
);
INSERT INTO "new_Cabinet" ("id", "name", "notes") SELECT "id", "name", "notes" FROM "Cabinet";
DROP TABLE "Cabinet";
ALTER TABLE "new_Cabinet" RENAME TO "Cabinet";
CREATE TABLE "new_Item" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "notes" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "cabinetId" TEXT NOT NULL,
    "doorId" TEXT,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Item_cabinetId_fkey" FOREIGN KEY ("cabinetId") REFERENCES "Cabinet" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Item_doorId_fkey" FOREIGN KEY ("doorId") REFERENCES "Door" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Item" ("cabinetId", "id", "name", "notes", "quantity", "updatedAt") SELECT "cabinetId", "id", "name", "notes", "quantity", "updatedAt" FROM "Item";
DROP TABLE "Item";
ALTER TABLE "new_Item" RENAME TO "Item";
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE UNIQUE INDEX "Door_cabinetId_label_key" ON "Door"("cabinetId", "label");
