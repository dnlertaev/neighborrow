from django.conf import settings
from django.db import transaction
from django.utils import timezone
from rest_framework import generics, permissions, status
from rest_framework.exceptions import AuthenticationFailed, PermissionDenied, ValidationError
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView
from rest_framework_simplejwt.exceptions import InvalidToken, TokenError
from rest_framework_simplejwt.settings import api_settings
from rest_framework_simplejwt.tokens import RefreshToken
from rest_framework_simplejwt.token_blacklist.models import BlacklistedToken, OutstandingToken
from .models import ResidentialComplex, User
from listings.models import Listing
from .serializers import (LoginSerializer, LogoutSerializer, RegisterSerializer, UserSerializer,
                          PasswordConfirmationSerializer, PasswordChangeSerializer, RefreshSerializer,
                          ResidentialComplexSerializer, VerifyResidenceSerializer)


class AuthThrottleMixin:
    throttle_classes = (ScopedRateThrottle,)
    throttle_scope = 'auth'


class RegisterView(AuthThrottleMixin, generics.CreateAPIView):
    permission_classes = (permissions.AllowAny,)
    authentication_classes = ()
    serializer_class = RegisterSerializer


def set_refresh_cookie(response, token):
    response.set_cookie(
        settings.REFRESH_COOKIE_NAME, str(token),
        max_age=int(api_settings.REFRESH_TOKEN_LIFETIME.total_seconds()),
        path=settings.REFRESH_COOKIE_PATH, secure=settings.REFRESH_COOKIE_SECURE,
        httponly=True, samesite=settings.REFRESH_COOKIE_SAMESITE)
    return response


def clear_refresh_cookie(response):
    response.delete_cookie(settings.REFRESH_COOKIE_NAME, path=settings.REFRESH_COOKIE_PATH,
                           samesite=settings.REFRESH_COOKIE_SAMESITE)
    return response


def refresh_from_request(request):
    """Return (token, from_cookie). A token in the body wins; otherwise the httpOnly cookie is used.

    CSRF protection for the cookie path: browsers attach cookies to cross-site requests, so a
    cookie-authenticated call must be JSON (an HTML form cannot send application/json, and a
    cross-site fetch with it triggers a CORS preflight that only CORS_ALLOWED_ORIGINS pass) and,
    when the browser sends an Origin header, it must be this API's own origin or an allowed one.
    """
    if 'refresh' in request.data:
        return request.data.get('refresh'), False
    token = request.COOKIES.get(settings.REFRESH_COOKIE_NAME)
    if not token:
        return None, False
    if request.content_type.split(';')[0].strip().lower() != 'application/json':
        raise PermissionDenied('Send this request as application/json.')
    origin = request.headers.get('Origin')
    allowed = {*settings.CORS_ALLOWED_ORIGINS, *settings.CSRF_TRUSTED_ORIGINS,
               f'{request.scheme}://{request.get_host()}'}
    if origin and origin not in allowed:
        raise PermissionDenied('Origin not allowed.')
    return token, True


class LoginView(AuthThrottleMixin, APIView):
    permission_classes = (permissions.AllowAny,)
    authentication_classes = ()

    def post(self, request):
        serializer = LoginSerializer(data=request.data, context={'request': request})
        serializer.is_valid(raise_exception=True)
        user = serializer.validated_data['user']
        refresh = RefreshToken.for_user(user)
        # The refresh token is only delivered as an httpOnly cookie, never to JavaScript.
        response = Response({'access': str(refresh.access_token), 'user': UserSerializer(user).data})
        return set_refresh_cookie(response, refresh)


class RefreshView(APIView):
    permission_classes = (permissions.AllowAny,)
    authentication_classes = ()
    throttle_classes = (ScopedRateThrottle,)
    throttle_scope = 'auth_refresh'

    def post(self, request):
        token, from_cookie = refresh_from_request(request)
        if not token:
            return Response({'detail': 'No refresh token provided.', 'code': 'token_not_valid'},
                            status=status.HTTP_401_UNAUTHORIZED)
        serializer = RefreshSerializer(data={'refresh': token}, context={'request': request})
        try:
            serializer.is_valid(raise_exception=True)
        except (TokenError, InvalidToken, AuthenticationFailed) as exc:
            detail = exc.args[0] if isinstance(exc, TokenError) else exc.detail
            response = Response({'detail': detail, 'code': 'token_not_valid'},
                                status=status.HTTP_401_UNAUTHORIZED)
            return clear_refresh_cookie(response) if from_cookie else response
        response = Response({'access': serializer.validated_data['access'],
                             'user': UserSerializer(serializer.user).data})
        rotated = serializer.validated_data.get('refresh')
        # With ROTATE_REFRESH_TOKENS the old token is blacklisted, so the cookie must be replaced.
        return set_refresh_cookie(response, rotated) if rotated else response


class ResidentialComplexListView(generics.ListAPIView):
    serializer_class = ResidentialComplexSerializer
    pagination_class = None
    queryset = ResidentialComplex.objects.filter(is_active=True)


class VerifyResidenceView(APIView):
    throttle_classes = (ScopedRateThrottle,)
    throttle_scope = 'residence_verify'

    @transaction.atomic
    def post(self, request):
        user = User.objects.select_for_update().get(pk=request.user.pk)
        serializer = VerifyResidenceSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        complex_id = serializer.validated_data['residential_complex']
        complex = ResidentialComplex.objects.filter(pk=complex_id, is_active=True).first()
        if complex is None:
            raise ValidationError({'residential_complex': 'Choose a listed residential complex.'})
        if user.is_resident_verified and user.residential_complex_id == complex.pk:
            raise ValidationError({'residential_complex': 'This residential complex is already confirmed.'})
        if not complex.check_code(serializer.validated_data['code']):
            raise ValidationError({'code': 'Incorrect code for the selected residential complex.'})
        verified_at = timezone.now()
        if user.is_resident_verified:
            Listing.objects.filter(owner=user, archived_at__isnull=True).update(archived_at=verified_at)
        updated = User.objects.filter(pk=user.pk, residential_complex_id=user.residential_complex_id,
            residential_verified_at=user.residential_verified_at).update(
            residential_complex=complex, residential_verified_at=verified_at)
        if not updated:
            raise ValidationError({'detail': 'Residential complex changed during verification. Try again.'})
        request.user.refresh_from_db()
        return Response(UserSerializer(request.user).data)


class LogoutView(APIView):
    def post(self, request):
        token, from_cookie = refresh_from_request(request)
        serializer = LogoutSerializer(data={'refresh': token} if token is not None else {})
        serializer.is_valid(raise_exception=True)
        try:
            token = RefreshToken(serializer.validated_data['refresh'])
            if str(token[api_settings.USER_ID_CLAIM]) != str(request.user.pk):
                return Response({'detail': 'Invalid refresh token.'}, status=400)
            token.blacklist()
        except (KeyError, TokenError):
            response = Response({'detail': 'Invalid refresh token.'}, status=400)
            return clear_refresh_cookie(response) if from_cookie else response
        return clear_refresh_cookie(Response(status=status.HTTP_204_NO_CONTENT))


def revoke_refresh_tokens(user):
    for token in OutstandingToken.objects.filter(user=user):
        BlacklistedToken.objects.get_or_create(token=token)


class MeView(generics.RetrieveUpdateDestroyAPIView):
    serializer_class = UserSerializer
    http_method_names = ['get', 'patch', 'delete', 'head', 'options']

    def get_object(self):
        return self.request.user

    def destroy(self, request, *args, **kwargs):
        serializer = PasswordConfirmationSerializer(data=request.data, context={'request': request})
        serializer.is_valid(raise_exception=True)
        with transaction.atomic():
            revoke_refresh_tokens(request.user)
            request.user.delete()
        return clear_refresh_cookie(Response(status=204))


class PasswordChangeView(AuthThrottleMixin, APIView):
    def post(self, request):
        serializer = PasswordChangeSerializer(data=request.data, context={'request': request})
        serializer.is_valid(raise_exception=True)
        with transaction.atomic():
            request.user.set_password(serializer.validated_data['new_password'])
            request.user.save(update_fields=['password'])
            revoke_refresh_tokens(request.user)
        return clear_refresh_cookie(Response({'detail': 'Password changed. Sign in again.'}))
