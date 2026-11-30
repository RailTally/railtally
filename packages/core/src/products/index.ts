export { type CatalogProduct, CatalogProductInput, findCommunityProduct, useCatalogProduct } from './community.ts';
export {
  addIdentifier,
  createProduct,
  deleteProduct,
  findPossibleDuplicates,
  findProductsByBarcode,
  getProduct,
  type IdentifierRow,
  listProducts,
  type ProductListOptions,
  type ProductRow,
  type ProductView,
  removeIdentifier,
  restoreProduct,
  setProductContents,
  updateProduct,
  type Warning,
} from './service.ts';
