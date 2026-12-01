import { DomainError } from '../../../domain/shared/errors/domain-error.js';

/**
 * Raiz de los errores de la capa de aplicacion.
 *
 * DomainError -> ApplicationError -> error del agregado. Un caso de uso falla por una decision de
 * negocio que el dominio por si solo no puede tomar: el techo de una pagina, una busqueda que
 * necesita un puerto. Sigue siendo un error de negocio, asi que el adaptador lo atrapa con la
 * misma raiz.
 *
 * Cuando la falla es de un agregado concreto, el caso de uso lanza el error de ese agregado
 * (`MovementError.unknownArticle`) en vez de inventar una jerarquia paralela: quien atrapa el
 * error del agregado cubre tambien lo que resolvio la capa de aplicacion.
 */
export class ApplicationError extends DomainError {}
