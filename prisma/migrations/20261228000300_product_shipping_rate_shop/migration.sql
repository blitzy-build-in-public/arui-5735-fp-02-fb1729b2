-- DropForeignKey
ALTER TABLE "ProductShippingRate" DROP CONSTRAINT "ProductShippingRate_productId_fkey";

-- DropForeignKey
ALTER TABLE "ProductShippingRate" DROP CONSTRAINT "ProductShippingRate_shippingRateId_fkey";

-- AlterTable
-- `shopId` reconciles the link with both parents, so it is added nullable, backfilled from the
-- link's own product and then made required: the migration applies to a table that already
-- holds links, and an existing link to another shop's rate is refused by the composite
-- foreign keys below rather than silently rewritten.
ALTER TABLE "ProductShippingRate" ADD COLUMN     "shopId" TEXT;
UPDATE "ProductShippingRate" AS psr SET "shopId" = p."shopId" FROM "Product" AS p WHERE p."id" = psr."productId";
ALTER TABLE "ProductShippingRate" ALTER COLUMN "shopId" SET NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "Product_id_shopId_key" ON "Product"("id", "shopId");

-- CreateIndex
CREATE INDEX "ProductShippingRate_shopId_idx" ON "ProductShippingRate"("shopId");

-- CreateIndex
CREATE UNIQUE INDEX "ShippingRate_id_shopId_key" ON "ShippingRate"("id", "shopId");

-- AddForeignKey
ALTER TABLE "ProductShippingRate" ADD CONSTRAINT "ProductShippingRate_productId_shopId_fkey" FOREIGN KEY ("productId", "shopId") REFERENCES "Product"("id", "shopId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductShippingRate" ADD CONSTRAINT "ProductShippingRate_shippingRateId_shopId_fkey" FOREIGN KEY ("shippingRateId", "shopId") REFERENCES "ShippingRate"("id", "shopId") ON DELETE CASCADE ON UPDATE CASCADE;

