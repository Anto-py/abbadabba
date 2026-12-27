-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN "subjectToVat" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "User" ADD COLUMN "vatFranchiseStart" TIMESTAMP(3);
